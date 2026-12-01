import React from 'react';
import { Platform, View } from 'react-native';
import { NavigationContainer, DefaultTheme, type NavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { colors, applyPendingResidentTheme, makeStyles, useThemeGeneration } from '../theme';
import { Loading } from '../components/ui';
import { useAuth } from '../auth/AuthContext';
import type { AppStackParamList, AuthStackParamList } from './types';

import { SignInScreen } from '../screens/SignInScreen';
import { RegisterScreen } from '../screens/RegisterScreen';
import { SetPasswordScreen, takeSetPasswordToken } from '../screens/SetPasswordScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { AccountScreen } from '../screens/AccountScreen';
import { ChangePasswordScreen } from '../screens/ChangePasswordScreen';
import { SecurityScreen } from '../screens/SecurityScreen';
import { PropertiesScreen } from '../screens/PropertiesScreen';
import { PropertyDetailScreen } from '../screens/PropertyDetailScreen';
import { BinCalendarScreen } from '../screens/BinCalendarScreen';
import { AddPropertyScreen } from '../screens/AddPropertyScreen';
import { DirectDebitScreen } from '../screens/DirectDebitScreen';
import { HardshipScreen } from '../screens/HardshipScreen';
import { PayRatesScreen } from '../screens/PayRatesScreen';
import { RatesHistoryScreen } from '../screens/RatesHistoryScreen';
import { ServiceRequestsScreen } from '../screens/ServiceRequestsScreen';
import { ServiceRequestDetailScreen } from '../screens/ServiceRequestDetailScreen';
import { NewServiceRequestScreen } from '../screens/NewServiceRequestScreen';
import { AddCommentScreen } from '../screens/AddCommentScreen';
import { RateRequestScreen } from '../screens/RateRequestScreen';
import { PlaceholderScreen } from '../screens/PlaceholderScreen';
import { CouncillorRequestsScreen } from '../screens/CouncillorRequestsScreen';
import { NewCouncillorRequestScreen } from '../screens/NewCouncillorRequestScreen';
import { CouncillorMeetingsScreen } from '../screens/CouncillorMeetingsScreen';
import { CouncillorMeetingPackScreen } from '../screens/CouncillorMeetingPackScreen';
import { CouncillorVotingHistoryScreen } from '../screens/CouncillorVotingHistoryScreen';
import { CouncillorInterestsScreen } from '../screens/CouncillorInterestsScreen';
import { CouncillorRequestOutcomesScreen } from '../screens/CouncillorRequestOutcomesScreen';
import { AboutScreen } from '../screens/AboutScreen';
import { ContactScreen } from '../screens/ContactScreen';
import { DynamicScreen } from '../screens/DynamicScreen';
import { FormsListScreen } from '../screens/FormsListScreen';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { NotificationSettingsScreen } from '../screens/NotificationSettingsScreen';
import { AppointmentsScreen } from '../screens/AppointmentsScreen';
import { RequestAppointmentScreen } from '../screens/RequestAppointmentScreen';
import { PermitsScreen } from '../screens/PermitsScreen';
import { ApplyPermitScreen } from '../screens/ApplyPermitScreen';
import { PermitDetailScreen } from '../screens/PermitDetailScreen';
import { ParkingPermitsScreen } from '../screens/ParkingPermitsScreen';
import { MyInfringementsScreen } from '../screens/MyInfringementsScreen';
import { MyInfringementScreen } from '../screens/MyInfringementScreen';
import { MyAnimalsScreen } from '../screens/MyAnimalsScreen';
import { MyOrdersScreen } from '../screens/MyOrdersScreen';
import { MyPremisesScreen } from '../screens/MyPremisesScreen';
import { MyPremisesDetailScreen } from '../screens/MyPremisesDetailScreen';
import { MyPoolScreen } from '../screens/MyPoolScreen';
import { ComplaintsScreen } from '../screens/ComplaintsScreen';
import { HelpArticleScreen, HelpScreen } from '../screens/HelpScreens';
import { AssistantScreen } from '../screens/AssistantScreen';
import { NewComplaintScreen } from '../screens/NewComplaintScreen';
import { ComplaintDetailScreen } from '../screens/ComplaintDetailScreen';
import { MyPoolDetailScreen } from '../screens/MyPoolDetailScreen';
import { MyFireSafetyScreen } from '../screens/MyFireSafetyScreen';
import { MyFireSafetyDetailScreen } from '../screens/MyFireSafetyDetailScreen';
import { MyInvoicesScreen } from '../screens/MyInvoicesScreen';
import { CouncilServicesScreen } from '../screens/CouncilServicesScreen';
import { ResidentApplyScreen } from '../screens/ResidentApplyScreen';
import { LandTitlesScreen } from '../screens/LandTitlesScreen';
import { MyVehiclesScreen } from '../screens/MyVehiclesScreen';
import { MyLicenceScreen } from '../screens/MyLicenceScreen';
import { MyBusinessScreen } from '../screens/MyBusinessScreen';
import { MyWorkersCompScreen } from '../screens/MyWorkersCompScreen';
import { MyEnterprisesScreen } from '../screens/MyEnterprisesScreen';
import { MyEnterpriseServicesScreen } from '../screens/MyEnterpriseServicesScreen';
import { MyBondsScreen } from '../screens/MyBondsScreen';
import { CommunityGrantsScreen } from '../screens/CommunityGrantsScreen';
import { SportsgroundSeasonsScreen } from '../screens/SportsgroundSeasonsScreen';
import { LibraryLoansScreen } from '../screens/LibraryLoansScreen';
import { SurveysScreen, SurveyAnswerScreen } from '../screens/SurveysScreen';
import { SigningScreen, SignDocumentScreen, DeclineDocumentScreen } from '../screens/SigningScreen';
import { PropertyInfoScreen } from '../screens/PropertyInfoScreen';
import { AddressRequestsScreen } from '../screens/AddressRequestsScreen';
import { InfoAccessScreen } from '../screens/InfoAccessScreen';
import { SpeakAtMeetingScreen } from '../screens/SpeakAtMeetingScreen';
import { GetInvolvedScreen } from '../screens/GetInvolvedScreen';
import { ImpoundedScreen } from '../screens/ImpoundedScreen';
import { ClaimsScreen } from '../screens/ClaimsScreen';
import { AssistedBinsScreen } from '../screens/AssistedBinsScreen';
import { PersonalInfoScreen } from '../screens/PersonalInfoScreen';
import { RatingCategoryScreen } from '../screens/RatingCategoryScreen';
import { RateRebatesScreen } from '../screens/RateRebatesScreen';
import { BinChangesScreen } from '../screens/BinChangesScreen';
import { NatureStripScreen } from '../screens/NatureStripScreen';
import { MyInvoiceDetailScreen } from '../screens/MyInvoiceDetailScreen';
import { PayMyAccountScreen } from '../screens/PayMyAccountScreen';
import { AskForArrangementScreen } from '../screens/AskForArrangementScreen';
import { MyOrderScreen } from '../screens/MyOrderScreen';
import { MyAnimalScreen } from '../screens/MyAnimalScreen';
import { ApplyParkingScreen } from '../screens/ApplyParkingScreen';
import { ParkingPermitScreen } from '../screens/ParkingPermitScreen';
import { PayPermitScreen } from '../screens/PayPermitScreen';
import { DevelopmentApplicationsScreen } from '../screens/DevelopmentApplicationsScreen';
import { DevelopmentApplicationScreen } from '../screens/DevelopmentApplicationScreen';
import { PayDevelopmentFeeScreen } from '../screens/PayDevelopmentFeeScreen';
import { WasteBookingsScreen } from '../screens/WasteBookingsScreen';
import { NewWasteBookingScreen } from '../screens/NewWasteBookingScreen';
import { WasteBookingDetailScreen } from '../screens/WasteBookingDetailScreen';
import { WasteNoticeboardScreen } from '../screens/WasteNoticeboardScreen';
import { VenuesScreen } from '../screens/VenuesScreen';
import { VenueSelectionScreen } from '../screens/VenueSelectionScreen';
import { VenueDetailScreen } from '../screens/VenueDetailScreen';
import { VenueAvailabilityScreen } from '../screens/VenueAvailabilityScreen';
import { NewVenueBookingScreen } from '../screens/NewVenueBookingScreen';
import { VenueBookingsScreen } from '../screens/VenueBookingsScreen';
import { VenueBookingDetailScreen } from '../screens/VenueBookingDetailScreen';
import { VenueFeesScreen } from '../screens/VenueFeesScreen';
import { EditVenueBookingScreen } from '../screens/EditVenueBookingScreen';
import { BookSeveralSpacesScreen } from '../screens/BookSeveralSpacesScreen';
import { TicketEventsScreen, TicketEventScreen, MyTicketsScreen } from '../screens/TicketsScreens';
import { ProgramsScreen, MyProgramsScreen } from '../screens/ProgramsScreens';
import { ConsultationsScreen } from '../screens/ConsultationsScreen';
import { ConsultationDetailScreen } from '../screens/ConsultationDetailScreen';
import { ConsultationSurveyScreen } from '../screens/ConsultationSurveyScreen';

const Auth = createNativeStackNavigator<AuthStackParamList>();
const App = createNativeStackNavigator<AppStackParamList>();

/* A function, so the navigation theme is rebuilt from the live colours when
   the council theme changes rather than frozen at import (Styling R3). */
const navTheme = () => ({
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: colors.bg, primary: colors.brand },
});

function AuthFlow() {
  return (
    <Auth.Navigator screenOptions={{ headerShown: false }}>
      <Auth.Screen name="SignIn" component={SignInScreen} />
      <Auth.Screen name="Register" component={RegisterScreen} />
      <Auth.Screen name="Help" component={HelpScreen} />
      <Auth.Screen name="HelpArticle" component={HelpArticleScreen} />
    </Auth.Navigator>
  );
}

function AppFlow() {
  return (
    <App.Navigator screenOptions={{ headerShown: false }}>
      <App.Screen name="Home" component={HomeScreen} />
      <App.Screen name="Account" component={AccountScreen} />
      <App.Screen name="ChangePassword" component={ChangePasswordScreen} />
      <App.Screen name="Security" component={SecurityScreen} />
      <App.Screen name="Properties" component={PropertiesScreen} />
      <App.Screen name="PropertyDetail" component={PropertyDetailScreen} />
      <App.Screen name="BinCalendar" component={BinCalendarScreen} />
      <App.Screen name="AddProperty" component={AddPropertyScreen} />
      <App.Screen name="DirectDebit" component={DirectDebitScreen} />
      <App.Screen name="Hardship" component={HardshipScreen} />
      <App.Screen name="PayRates" component={PayRatesScreen} />
      <App.Screen name="RatesHistory" component={RatesHistoryScreen} />
      <App.Screen name="ServiceRequests" component={ServiceRequestsScreen} />
      <App.Screen name="ServiceRequestDetail" component={ServiceRequestDetailScreen} />
      <App.Screen name="NewServiceRequest" component={NewServiceRequestScreen} />
      <App.Screen name="AddComment" component={AddCommentScreen} />
      <App.Screen name="RateRequest" component={RateRequestScreen} />
      <App.Screen name="FormsList" component={FormsListScreen} />
      <App.Screen name="DynamicScreen" component={DynamicScreen} />
      <App.Screen name="Notifications" component={NotificationsScreen} />
      <App.Screen name="NotificationSettings" component={NotificationSettingsScreen} />
      <App.Screen name="About" component={AboutScreen} />
      {/* Registered for every signed-in account and gated by nothing. The
          dead-end screens all link here, and a link that lands on an
          unregistered route throws and takes the app down. */}
      <App.Screen name="Contact" component={ContactScreen} />
      <App.Screen name="CouncillorRequests" component={CouncillorRequestsScreen} />
      <App.Screen name="NewCouncillorRequest" component={NewCouncillorRequestScreen} />
      {/* Same component as ServiceRequestDetail: a councillor request IS a
          service request with a different type kind, so it earns the same
          screen rather than a copy that drifts. */}
      <App.Screen name="CouncillorRequestDetail" component={ServiceRequestDetailScreen} />
      {/* The councillor's governance screens. Registered for every signed-in
          account, exactly like the Councillor Requests screens above: the
          drawer decides what to OFFER, and the server decides what to answer.
          Registering them conditionally would mean a stale menu or a push
          notification navigating to a route that does not exist, which throws
          and takes the app down. */}
      <App.Screen name="CouncillorMeetings" component={CouncillorMeetingsScreen} />
      <App.Screen name="CouncillorMeetingPack" component={CouncillorMeetingPackScreen} />
      <App.Screen name="CouncillorVotingHistory" component={CouncillorVotingHistoryScreen} />
      <App.Screen name="CouncillorInterests" component={CouncillorInterestsScreen} />
      <App.Screen name="CouncillorRequestOutcomes" component={CouncillorRequestOutcomesScreen} />
      <App.Screen name="Placeholder" component={PlaceholderScreen} />
      <App.Screen name="Venues" component={VenuesScreen} />
      <App.Screen name="VenueSelection" component={VenueSelectionScreen} />
      <App.Screen name="VenueDetail" component={VenueDetailScreen} />
      <App.Screen name="VenueAvailability" component={VenueAvailabilityScreen} />
      <App.Screen name="NewVenueBooking" component={NewVenueBookingScreen} />
      <App.Screen name="Appointments" component={AppointmentsScreen} />
      <App.Screen name="RequestAppointment" component={RequestAppointmentScreen} />
      <App.Screen name="Permits" component={PermitsScreen} />
      <App.Screen name="ApplyPermit" component={ApplyPermitScreen} />
      <App.Screen name="PermitDetail" component={PermitDetailScreen} />
      <App.Screen name="PayPermit" component={PayPermitScreen} />
      {/* Parking permits, inside the permits module. Registered unconditionally
          like every other screen here: the menu decides what to OFFER and the
          server decides what to ANSWER, and a conditional registration would
          mean a stale menu or a notification navigating to a route that does
          not exist, which throws and takes the app down. */}
      <App.Screen name="ParkingPermits" component={ParkingPermitsScreen} />
      <App.Screen name="ApplyParking" component={ApplyParkingScreen} />
      <App.Screen name="ParkingPermit" component={ParkingPermitScreen} />
      <App.Screen name="MyInfringements" component={MyInfringementsScreen} />
      <App.Screen name="MyInfringement" component={MyInfringementScreen} />
      <App.Screen name="MyAnimals" component={MyAnimalsScreen} />
      <App.Screen name="MyOrders" component={MyOrdersScreen} />
      <App.Screen name="MyOrder" component={MyOrderScreen} />
      <App.Screen name="MyPremises" component={MyPremisesScreen} />
      <App.Screen name="MyPremisesDetail" component={MyPremisesDetailScreen} />
      <App.Screen name="Help" component={HelpScreen} />
      <App.Screen name="HelpArticle" component={HelpArticleScreen} />
      <App.Screen name="Assistant" component={AssistantScreen} />
      <App.Screen name="Complaints" component={ComplaintsScreen} />
      <App.Screen name="NewComplaint" component={NewComplaintScreen} />
      <App.Screen name="ComplaintDetail" component={ComplaintDetailScreen} />
      <App.Screen name="MyPool" component={MyPoolScreen} />
      <App.Screen name="MyPoolDetail" component={MyPoolDetailScreen} />
      <App.Screen name="MyFireSafety" component={MyFireSafetyScreen} />
      <App.Screen name="MyFireSafetyDetail" component={MyFireSafetyDetailScreen} />
      <App.Screen name="MyInvoices" component={MyInvoicesScreen} />
      <App.Screen name="CouncilServices" component={CouncilServicesScreen} />
      <App.Screen name="ResidentApply" component={ResidentApplyScreen} />
      <App.Screen name="LandTitles" component={LandTitlesScreen} />
      <App.Screen name="MyVehicles" component={MyVehiclesScreen} />
      <App.Screen name="MyLicence" component={MyLicenceScreen} />
      <App.Screen name="MyBusiness" component={MyBusinessScreen} />
      <App.Screen name="MyWorkersComp" component={MyWorkersCompScreen} />
      <App.Screen name="MyEnterprises" component={MyEnterprisesScreen} />
      <App.Screen name="MyEnterpriseServices" component={MyEnterpriseServicesScreen} />
      <App.Screen name="MyBonds" component={MyBondsScreen} />
      <App.Screen name="CommunityGrants" component={CommunityGrantsScreen} />
      <App.Screen name="SportsgroundSeasons" component={SportsgroundSeasonsScreen} />
      <App.Screen name="LibraryLoans" component={LibraryLoansScreen} />
      <App.Screen name="Surveys" component={SurveysScreen} />
      <App.Screen name="SurveyAnswer" component={SurveyAnswerScreen} />
      <App.Screen name="Signing" component={SigningScreen} />
      <App.Screen name="SignDocument" component={SignDocumentScreen} />
      <App.Screen name="DeclineDocument" component={DeclineDocumentScreen} />
      <App.Screen name="PropertyInfo" component={PropertyInfoScreen} />
      <App.Screen name="AddressRequests" component={AddressRequestsScreen} />
      <App.Screen name="InfoAccess" component={InfoAccessScreen} />
      <App.Screen name="SpeakAtMeeting" component={SpeakAtMeetingScreen} />
      <App.Screen name="GetInvolved" component={GetInvolvedScreen} />
      <App.Screen name="Impounded" component={ImpoundedScreen} />
      <App.Screen name="Claims" component={ClaimsScreen} />
      <App.Screen name="AssistedBins" component={AssistedBinsScreen} />
      <App.Screen name="PersonalInfo" component={PersonalInfoScreen} />
      <App.Screen name="RatingCategory" component={RatingCategoryScreen} />
      <App.Screen name="RateRebates" component={RateRebatesScreen} />
      <App.Screen name="BinChanges" component={BinChangesScreen} />
      <App.Screen name="NatureStrip" component={NatureStripScreen} />
      <App.Screen name="MyInvoiceDetail" component={MyInvoiceDetailScreen} />
      <App.Screen name="PayMyAccount" component={PayMyAccountScreen} />
      <App.Screen name="AskForArrangement" component={AskForArrangementScreen} />
      <App.Screen name="MyAnimal" component={MyAnimalScreen} />
      <App.Screen name="DevelopmentApplications" component={DevelopmentApplicationsScreen} />
      <App.Screen name="DevelopmentApplication" component={DevelopmentApplicationScreen} />
      <App.Screen name="PayDevelopmentFee" component={PayDevelopmentFeeScreen} />
      <App.Screen name="WasteBookings" component={WasteBookingsScreen} />
      <App.Screen name="NewWasteBooking" component={NewWasteBookingScreen} />
      <App.Screen name="WasteBookingDetail" component={WasteBookingDetailScreen} />
      <App.Screen name="WasteNoticeboard" component={WasteNoticeboardScreen} />
      <App.Screen name="VenueBookings" component={VenueBookingsScreen} />
      <App.Screen name="VenueBookingDetail" component={VenueBookingDetailScreen} />
      <App.Screen name="VenueFees" component={VenueFeesScreen} />
      <App.Screen name="EditVenueBooking" component={EditVenueBookingScreen} />
      <App.Screen name="BookSeveralSpaces" component={BookSeveralSpacesScreen} />
      <App.Screen name="TicketEvents" component={TicketEventsScreen} />
      <App.Screen name="TicketEvent" component={TicketEventScreen} />
      <App.Screen name="MyTickets" component={MyTicketsScreen} />
      <App.Screen name="Programs" component={ProgramsScreen} />
      <App.Screen name="MyPrograms" component={MyProgramsScreen} />
      <App.Screen name="Consultations" component={ConsultationsScreen} />
      <App.Screen name="ConsultationDetail" component={ConsultationDetailScreen} />
      <App.Screen name="ConsultationSurvey" component={ConsultationSurveyScreen} />
    </App.Navigator>
  );
}

/**
 * Where a tapped push notification lands.
 *
 * The service worker sends the destination two different ways because the two
 * situations need different mechanisms (see pwa/sw.js): a postMessage when the
 * app is already open, and a `?lgerpPush=` query parameter when the tap had to
 * launch it, since a message posted to a window that is still booting reaches
 * nobody. Both are handled here, in the one place that holds the navigator.
 *
 * The screen name is NEVER trusted. It was typed into a database by staff when
 * they composed the notice, notices outlive app builds, and navigating to an
 * unregistered route throws and takes the app down — a spectacular way to fail
 * at showing somebody a message about their bin day. The navigator's own route
 * list is the honest check, exactly as NotificationsScreen already does it, and
 * an unrecognised destination simply leaves the resident on the home screen with
 * the notice waiting in their inbox.
 *
 * Everything is wrapped and best-effort: on native, and in any browser with no
 * service worker, this hook does nothing at all.
 */
function usePushNavigation(
  navRef: React.MutableRefObject<NavigationContainerRef<AppStackParamList> | null>,
  signedIn: boolean,
) {
  React.useEffect(() => {
    // Only once the resident is signed in. Navigating a signed-out app to
    // ServiceRequestDetail lands on a screen that immediately 401s; the notice
    // is still in their inbox after they sign in, which is the better outcome.
    if (!signedIn || Platform.OS !== 'web') return;

    /* A DESTINATION FROM OUTSIDE THE APP IS CHECKED AGAINST AN ALLOW-LIST, not
       against "is this a screen that exists".
       `?lgerpPush=` carries a screen NAME from a notification or a URL, and this
       used to accept any name the navigator had registered. While the staff
       sign-in and the field designer were registered screens in this app, that
       meant a crafted URL could put a signed-in resident on a staff screen. Both
       screens are gone now, so the specific hole is closed twice over, but the
       shape of the check was the real defect: "a screen we happen to have"
       grants whatever somebody adds next. A notification only ever needs to open
       the handful of destinations a notification is about. */
    const PUSH_DESTINATIONS = new Set([
      'ServiceRequestDetail', 'ServiceRequests', 'Notifications', 'NotificationSettings',
      'PermitDetail', 'Permits', 'ParkingPermits', 'ParkingPermit',
      /* A reminder that a penalty notice is coming due is one of the few
         notifications a council sends that a person acts on immediately, and
         the thing they act on is the notice itself. */
      'MyInfringements', 'MyInfringement',
      /* A notice that an annual permit is about to expire, or that an animal
         has been picked up, is one a person acts on immediately, and the thing
         they act on is the animal itself. */
      'MyAnimals', 'MyAnimal',
      'MyOrders', 'MyOrder',
      /* A notice that an inspection has happened, or that the window to ask
         about a score is closing, is one a business acts on immediately, and
         the thing they act on is the premises itself. */
      'MyPremises', 'MyPremisesDetail',
      /* And the same for a pool and for a building with a fire safety schedule:
         the thing a resident acts on is the pool or the building itself. */
      'MyPool', 'MyPoolDetail', 'MyFireSafety', 'MyFireSafetyDetail',
      /* An acknowledgement or an outcome is read on the complaint itself. */
      'Complaints', 'ComplaintDetail',
      /* And a sundry invoice, which is the record the debtor acts on. */
      'MyInvoices', 'MyInvoiceDetail', 'PayMyAccount', 'AskForArrangement',
      /* A decision on a licence, a membership or a booking is read on the service list. */
      'CouncilServices',
      'WasteBookingDetail', 'WasteBookings',
      'VenueBookingDetail', 'VenueBookings', 'Appointments', 'BinCalendar',
      'Consultations', 'ConsultationDetail', 'Rates', 'RatesHistory',
      'CouncillorRequests', 'CouncillorMeetings', 'Account', 'Home',
    ]);
    const go = (screen: unknown, params: unknown) => {
      const nav = navRef.current;
      const target = typeof screen === 'string' ? screen.trim() : '';
      if (!nav || !target || !PUSH_DESTINATIONS.has(target)) return;
      try {
        const names = (nav.getRootState() as any)?.routeNames as string[] | undefined;
        if (!names || !names.includes(target)) return;
        (nav.navigate as any)(target, params ?? undefined);
      } catch { /* a bad destination must never be worse than no destination */ }
    };

    // 1. The app was already open when the notification was tapped.
    let off = () => {};
    try {
      const sw = (globalThis as any)?.navigator?.serviceWorker;
      if (sw && typeof sw.addEventListener === 'function') {
        const onMessage = (e: any) => {
          const d = e?.data;
          if (d && d.type === 'lgerp-notification-click') go(d.screen, d.params);
        };
        sw.addEventListener('message', onMessage);
        off = () => { try { sw.removeEventListener('message', onMessage); } catch { /* already gone */ } };
      }
    } catch { /* no service worker here */ }

    // 2. The tap launched the app. Read the parameter once, then strip it from
    //    the address bar — left there it would re-navigate on every reload,
    //    which is how a resident gets stuck unable to reach their home screen.
    try {
      const loc: any = (globalThis as any)?.window?.location;
      const url = loc?.href ? new URL(loc.href) : null;
      const raw = url?.searchParams.get('lgerpPush');
      if (url && raw) {
        url.searchParams.delete('lgerpPush');
        try { (globalThis as any).window.history.replaceState({}, '', url.toString()); } catch { /* cosmetic */ }
        const parsed = JSON.parse(raw);
        // After a paint, so the navigator has mounted its routes.
        setTimeout(() => go(parsed?.screen, parsed?.params), 0);
      }
    } catch { /* a malformed parameter is not worth a crash on start-up */ }

    return off;
  }, [navRef, signedIn]);
}

export function RootNavigator() {
  const styles = useStyles();
  const themeGen = useThemeGeneration();
  const theme = React.useMemo(() => navTheme(), [themeGen]);
  const { ready, token } = useAuth();
  const navRef = React.useRef<NavigationContainerRef<AppStackParamList> | null>(null);
  usePushNavigation(navRef, !!token);
  /* A one-time "choose your password" link from the council. Read once, at
     start-up, before anything else is drawn. */
  const [setPasswordToken, setSetPasswordToken] = React.useState<string | null>(() => takeSetPasswordToken());
  if (setPasswordToken) {
    return <SetPasswordScreen token={setPasswordToken} onFinished={() => setSetPasswordToken(null)} />;
  }
  if (!ready) {
    return (
      <View style={styles.bgBgFill}>
        <Loading label="Loading…" />
      </View>
    );
  }
  return (
    /* ---- WCAG 2.4.2 Page Titled, Level A ---------------------------------
       React Navigation's web integration names the browser tab after the ROUTE
       on every state change — "SignIn", "ServiceRequests", "NewVenueBooking".
       Those are developer identifiers, not descriptions of the page, and on the
       web build the title is the first thing a screen reader announces after a
       navigation. Turning it off hands the job to the screens, which know their
       real titles: AppHeader sets one on every signed-in screen, and the two
       signed-out screens set their own. Left enabled it simply overwrote them. */
    <NavigationContainer theme={theme} ref={navRef} documentTitle={{ enabled: false }}
      /* A theme that arrived in the background is put on at the next screen
         change, never under the resident mid-form (Styling R2). */
      onStateChange={() => applyPendingResidentTheme()}>
      {token ? <AppFlow /> : <AuthFlow />}
    </NavigationContainer>
  );
}

const useStyles = makeStyles(() => ({
  bgBgFill: { flex: 1, backgroundColor: colors.bg },
}));
