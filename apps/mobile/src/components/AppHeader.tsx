import React, { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from './icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors, spacing, type, components, makeStyles, fs } from '../theme';
import { useAuth } from '../auth/AuthContext';
import { useCouncillorAccess, useCouncillorRefusal } from '../auth/councillorAccess';
import { openNavExtra, useResidentNav } from '../navigation/residentNav';
import { environmentBandShown, subscribeEnvironmentBand } from './EnvironmentBanner';
import type { AppStackParamList } from '../navigation/types';

type Nav = NativeStackNavigationProp<AppStackParamList>;

/**
 * The purple brand header on every signed-in screen.
 *
 * **The chrome is derived, never declared.** Screens used to pass `showMenu` or
 * `canGoBack` themselves, and after forty-odd screens the two had drifted into
 * three different behaviours: some screens offered only a back arrow, some only
 * the menu, and a few — reachable from the drawer AND from a Home tile — offered
 * the menu with no way back at all, so arriving from Home left you stranded.
 *
 * One rule now, applied everywhere:
 *
 *   * **Back** appears whenever there is somewhere to go back to. The navigator
 *     knows that; the screen does not need an opinion.
 *   * **The menu is always reachable.** Being three levels deep is not a reason
 *     to lose the way out.
 *
 * **Both live on the LEFT**, back then menu. The drawer slides in from the left
 * edge, so its handle belongs on the same side it comes from — a menu on the
 * right that opens a panel on the left makes the panel feel like it came from
 * nowhere. (It was briefly on the right here, to keep it clear of the back
 * arrow. That solved a layout problem by creating a comprehension one.)
 *
 * **Whichever control comes first sits at the leading edge**, one standard margin
 * in. The back slot used to hold its width when empty, on the theory that the
 * menu should then be at the same x on every screen. What that actually produced
 * was a hamburger floating a finger's width in from the corner of the Home
 * screen with nothing beside it to explain the gap — a header that looks broken
 * to buy a consistency nobody can perceive. The menu is always on the left and
 * always the last thing before the title; that is the part people notice.
 *
 * The props remain, as overrides for the rare screen that genuinely needs to
 * suppress one (a forced change-password gate, say). They are deliberately
 * `boolean | undefined`: undefined means "derive it", which is what every
 * ordinary screen wants. `db/residentmoduletest.js` fails the build if a screen
 * starts hand-declaring them again.
 */
export function AppHeader({ title, showMenu, canGoBack, onBack }: { title: string; showMenu?: boolean; canGoBack?: boolean; onBack?: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const [open, setOpen] = useState(false);
  const { width: windowWidth } = useWindowDimensions();

  /* Who pays for the notch.
   *
   * On a NATIVE build the environment band is the first row of the app's column
   * (there is no fixed positioning off the web), so it is the band that sits
   * under the status bar and the band that takes the inset. Adding it here as
   * well would put a blank strip the height of the status bar between the band
   * and this header, which reads as a rendering fault. On the web the band is
   * fixed and out of the flow, and insets.top is 0 there anyway, so nothing
   * about this changes for the app councils actually serve. */
  const [bandAbove, setBandAbove] = useState(environmentBandShown);
  React.useEffect(() => subscribeEnvironmentBand(() => setBandAbove(environmentBandShown())), []);
  const topInset = bandAbove ? 0 : insets.top;

  // Derived from the navigator, so it is right on every screen without anybody
  // remembering to say so.
  const back = onBack ? true : (canGoBack ?? nav.canGoBack());
  const menu = showMenu ?? true;

  /* Narrow enough that the title cannot have both its own room and a matching
   * blank on the right. 360 is below every phone this app is designed for and
   * above the 320px reflow floor, so it only ever fires on a zoomed or very
   * small window — which is exactly when the title is the thing being lost. */
  const tight = windowWidth < 360;

  // ---- WCAG 2.4.2 Page Titled (Level A), on the web build --------------------
  // React Navigation names the browser tab after the ROUTE — "SignIn",
  // "ServiceRequests", "NewVenueBooking". That is a developer's identifier, not
  // a description of the page, and it is the first thing a screen reader reads
  // out after every navigation in this app. The screen already knows its real
  // title; this puts it where the browser and the screen reader look for it.
  //
  // It runs on FOCUS, not on mount. React Navigation's stack keeps the screen
  // you came from mounted underneath, so a plain mount effect fires once on the
  // way in and never again — go to Notifications and press Back and the page is
  // Home while the title, and everything reading it, still says "Notifications".
  // Measured: the tab, and the first thing a screen reader announces after Back,
  // named the screen the resident had just left. `useFocusEffect` fires every
  // time this screen becomes the visible one, in both directions.
  useFocusEffect(
    React.useCallback(() => {
      if (Platform.OS !== 'web') return;
      const doc = (globalThis as any)?.document;
      if (doc) doc.title = `${title} — Council services`;
    }, [title]),
  );

  return (
    <>
      {/* `role="banner"` and the `main` on the body below are the only two
          landmarks this app has. Without them a screen-reader user cannot skip
          the header — there is no landmark to jump past and no skip link on a
          React Native surface — so every screen begins by re-reading the same
          three controls. */}
      <View role="banner" style={[styles.header, { paddingTop: topInset + 8 }]}>
        <View style={styles.leftCluster}>
          {/* No placeholder when there is nowhere to go back to — the menu takes
              the leading edge instead of sitting behind an invisible gap. */}
          {back && (
            <Pressable hitSlop={10} onPress={() => (onBack ? onBack() : nav.goBack())} style={({ pressed }) => [styles.iconBtn, pressed && styles.pressedFade]} accessibilityRole="button" accessibilityLabel="Go back">
              <Ionicons name="chevron-back" size={26} color={colors.onBrand} />
            </Pressable>
          )}
          {menu && (
            <Pressable hitSlop={10} onPress={() => setOpen(true)} style={({ pressed }) => [styles.iconBtn, pressed && styles.pressedFade]} accessibilityRole="button" accessibilityLabel="Open the menu" aria-expanded={open}>
              <Ionicons name="menu" size={26} color={colors.onBrand} />
            </Pressable>
          )}
        </View>
        {/* The screen's title, and the only heading on the screen. Without the
            header role a screen-reader user has no outline to navigate by and
            no announcement of where a navigation landed them (WCAG 1.3.1).

            ---- Why it is allowed two lines, and why the spacer goes away -----
            It was `numberOfLines={1}` against a fixed-width spacer, and at 200%
            zoom that threw the screen's name away rather than wrapping it.
            Measured at a 195px layout viewport (200% of a 390px phone): the
            left cluster took 80px, the spacer reserved 80 more, and the title
            was left with 19px of the 179 available — so "My Service Requests"
            rendered as "M." and "Notification Settings" as "N.". That is
            content lost with no way to scroll to it (WCAG 1.4.4 Resize Text and
            1.4.10 Reflow, both AA), on the one line that says which screen the
            resident is looking at.

            So the spacer is a nicety that yields: it exists only to centre the
            title on the SCREEN rather than on the space left over, and at a
            width where the title cannot fit, a perfectly centred unreadable
            title is the wrong trade. Below the threshold it collapses and the
            title takes the whole remainder, over two lines if it needs them. */}
        <Text accessibilityRole="header" style={styles.title} numberOfLines={tight ? 2 : 1}>{title}</Text>
        <View style={[styles.rightSpacer, { width: tight ? 0 : (back ? 40 : 0) + (menu ? 40 : 0) }]} />
      </View>
      <DrawerMenu open={open} onClose={() => setOpen(false)} />
    </>
  );
}

type Item = {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  module?: string;
  /** Reserved for elected members — see the filter in DrawerMenu. */
  councillorOnly?: boolean;
  /**
   * Reserved for an elected member whose seat is CURRENT, which is a narrower
   * test than `councillorOnly` and one only the server can make: the customer
   * flag outlives the term. See auth/councillorAccess.ts.
   */
  servingCouncillorOnly?: boolean;
  /** Drawn only while this module is OFF: "Help and information" stands in
   *  for the Concierge when the council has the Concierge's module switched off,
   *  so the help articles are never lost from the menu. */
  onlyWhenModuleOff?: string;
} & (
  | { to: keyof AppStackParamList }
  | { placeholder: string }
);

// `module` ties a menu entry to the council's app-config visibility toggle; items
// without one (Home, About, Notification Settings…) always show. Every entry with a `module`
// here MUST also appear as a Home-screen tile with the SAME key (and vice versa)
// — kept in sync with HomeScreen.tsx's `services`/`bookings`/`details` rows and
// with ResidentAppSettings.tsx's staff-facing toggle list on the web side, so a
// module is never reachable from one place but not the other. (Regression:
// residentmoduletest.js checks this statically.)
const MENU: Item[] = [
  { label: 'Home', icon: 'home-outline', to: 'Home' },
  { label: 'Notifications', icon: 'notifications-outline', to: 'Notifications', module: 'notifications' },
  { label: 'Councillor Requests', icon: 'library-outline', to: 'CouncillorRequests', module: 'councillor_requests', councillorOnly: true },
  // Deliberately carries no `module` key. There is no staff toggle for the
  // governance portal, and inventing one here would break the three-way parity
  // residentmoduletest.js holds between this list, the Home tiles and the staff
  // settings page. What gates it is the server's own answer instead.
  { label: 'My Meetings', icon: 'documents-outline', to: 'CouncillorMeetings', servingCouncillorOnly: true },
  { label: 'Service Requests', icon: 'clipboard-outline', to: 'ServiceRequests', module: 'service_requests' },
  { label: 'Feedback and complaints', icon: 'chatbubbles-outline', to: 'Complaints', module: 'service_requests' },
  /* ONE DOOR FOR QUESTIONS AND FOR GETTING THINGS DONE (11 November, Changes
     for Claude v1: "Can the 2 be combined under Ask the Concierge"). The help
     articles are inside the Concierge now ("Browse help topics"), so "Help and
     information" is only drawn when the Concierge itself is not offered. */
  { label: 'Ask the Concierge', icon: 'chatbubble-ellipses-outline', to: 'Assistant', module: 'service_requests' },
  { label: 'Help and information', icon: 'help-circle-outline', to: 'Help', onlyWhenModuleOff: 'service_requests' },
  { label: 'Council Forms', icon: 'document-text-outline', to: 'FormsList', module: 'council_forms' },
  { label: 'Community Consultations', icon: 'megaphone-outline', to: 'Consultations', module: 'consultations' },
  { label: 'Permits', icon: 'document-text-outline', to: 'Permits', module: 'permits' },
  { label: 'Parking Permits', icon: 'car-outline', to: 'ParkingPermits', module: 'parking_permits' },
  { label: 'Penalty Notices', icon: 'document-text-outline', to: 'MyInfringements', module: 'infringements' },
  { label: 'Animals', icon: 'paw-outline', to: 'MyAnimals', module: 'animals' },
  { label: 'Orders & notices', icon: 'document-text-outline', to: 'MyOrders', module: 'orders' },
  { label: 'My premises', icon: 'storefront-outline', to: 'MyPremises', module: 'health' },
  { label: 'My pool', icon: 'water-outline', to: 'MyPool', module: 'pools' },
  { label: 'Fire safety', icon: 'flame-outline', to: 'MyFireSafety', module: 'fire_safety' },
  { label: 'Utilities, Registry & Enterprises', icon: 'apps-outline', to: 'CouncilServices', module: 'council_services' },
  { label: 'My invoices', icon: 'receipt-outline', to: 'MyInvoices', module: 'invoices' },
  { label: 'Development Applications', icon: 'business-outline', to: 'DevelopmentApplications', module: 'development_applications' },
  { label: 'Appointments', icon: 'time-outline', to: 'Appointments', module: 'appointments' },
  { label: 'Venue Bookings', icon: 'calendar-outline', to: 'VenueBookings', module: 'venue_bookings' },
  { label: 'Waste Bookings', icon: 'trash-outline', to: 'WasteBookings', module: 'waste_bookings' },
  { label: 'iWasteless Noticeboard', icon: 'megaphone-outline', to: 'WasteNoticeboard', module: 'waste_noticeboard' },
  { label: 'My Rates', icon: 'card-outline', to: 'PayRates', module: 'rates' },
  { label: 'My Properties', icon: 'business-outline', to: 'Properties', module: 'properties' },
  { label: 'My Account', icon: 'person-outline', to: 'Account', module: 'account' },
  // Deliberately carries no `module` key. The council can hide the Notifications
  // inbox, but a resident must always be able to reach their own consent and
  // turn the messages off — a setting you cannot get to is not a choice.
  { label: 'Notification Settings', icon: 'options-outline', to: 'NotificationSettings' },
  // Also deliberately without a `module` key, and for a sharper version of the
  // same reason. Seventeen screens in this app end a sentence with "contact the
  // council"; a council able to switch this off would leave every one of them
  // pointing at nothing. It is also the entry a resident goes looking for when
  // the app itself is the thing that has failed them, which is exactly when it
  // must not be hidden. Everything it shows comes from the council's own
  // configuration — see util/councilContact.ts.
  { label: 'Contact the council', icon: 'call-outline', to: 'Contact' },
  { label: 'About', icon: 'information-circle-outline', to: 'About' },
  /* REMOVED: 'Language', which pointed at the generic "on the way" placeholder.
   *
   * Every other entry in this always-visible drawer leads to a working screen,
   * so a permanent dead end among them reads as a broken app rather than as a
   * feature not built yet. There is no language switching in the resident app:
   * nothing is translated, so there is nothing for the entry to lead to and no
   * date it becomes true.
   *
   * The alternative was to give it a `module` key so a council could hide it,
   * and that is the wrong fix here. A module key is a three-way contract: the
   * key must also exist as a Home-screen tile and as a switch on the staff
   * Resident App settings page, and residentmoduletest.js asserts all three
   * agree. Adding one would mean inventing a council-facing switch, and a Home
   * tile, for a feature that does not exist, offering every council an on/off
   * control over nothing. Hiding a dead end behind a toggle still leaves it a
   * dead end for every council that does not find the toggle.
   *
   * So it goes, and it comes back as a real entry the day there is a language
   * screen behind it. The `placeholder` variant of `Item` is deliberately kept
   * (see the type above) so an honest coming-soon entry is still expressible. */
];

function DrawerMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<Nav>();
  const { account, signOut, isModuleOn, isCouncillor, isModuleIn} = useAuth();
  /* The council's own wording and their own entries. Empty for a council that
     has never opened the staff Navigation screen, so the menu below is the app
     as shipped until somebody says otherwise. Named `council` rather than `nav`
     because `nav` is already the navigator in this function. */
  const council = useResidentNav();
  // Three independent gates. `module` is the council-wide visibility toggle
  // staff control; `councillorOnly` is about who is signed in. A council can
  // switch Councillor Requests off entirely, and even when it is on, a resident
  // never sees it — nor could they use it if they did, since the endpoints check
  // the same flag.
  //
  // `servingCouncillorOnly` is the third, and it is the only one the app cannot
  // answer for itself. A customer record stays flagged as a councillor after the
  // term on it has ended, and the governance endpoints check the register rather
  // than the flag — so this one is the SERVER's answer to a single question
  // asked once per session, and it is 'unknown' until it arrives. A resident
  // must never see an entry that is not theirs, so unknown means hidden.
  const servingCouncillor = useCouncillorAccess() === 'granted';
  // ---- And when the answer is no, SAY SO ----------------------------------
  // A term ends on a date. The morning after, an account that has carried "My
  // Meetings" for four years signs in and the server refuses — so the entry is
  // not drawn, and until now nothing anywhere said why. A former councillor met
  // an app that had quietly lost a section overnight, which is indistinguishable
  // from an app that is broken, and the one thing they could not do was find out
  // which. It is the same defect as a meeting missing from a list: an absence
  // that answers two different questions the same way.
  //
  // So the refusal gets the sentence the server sent with it, in the place the
  // entry used to be. It is non-null only for an account still FLAGGED as a
  // councillor whose register row or term no longer holds — an ordinary resident
  // is never told about a section that was never theirs, and a probe that has not
  // answered yet (a tunnel, a server still starting) says nothing rather than
  // explaining a lost seat that has not been lost.
  const councillorRefusal = useCouncillorRefusal();
  const menu = MENU.filter((m) =>
    (!m.module || (isModuleOn(m.module) && isModuleIn(m.module, 'menu')))
    && (!m.councillorOnly || isCouncillor)
    && (!m.servingCouncillorOnly || servingCouncillor)
    && (!m.onlyWhenModuleOff || !(isModuleOn(m.onlyWhenModuleOff) && isModuleIn(m.onlyWhenModuleOff, 'menu'))));

  const goItem = (m: Item) => {
    onClose();
    if ('to' in m) {
      // @ts-expect-error — these destinations take no required params.
      nav.navigate(m.to);
    } else {
      nav.navigate('Placeholder', { title: m.placeholder });
    }
  };

  /* =======================================================================
   * THE COUNCIL'S OWN WORDING, AND THEIR OWN ENTRIES.
   *
   * MENU above is what this app SHIPS, and until now it was the final word:
   * every label was compiled in, so a council that wanted "Concierge" called
   * "Book an appointment" needed a new build of the app — an export and a
   * repackage of the PWA, or a store resubmission and a review.
   *
   * Two things come from the council now. A LABEL, for any entry tied to a
   * module key, replaced by what they typed on the staff Navigation screen.
   * And their OWN entries — a form they published, a link to their own page —
   * appended after the built-in ones.
   *
   * THE ORDER OF THE BUILT-IN ENTRIES IS NOT COUNCIL-CONFIGURABLE, and that is
   * a decision rather than an omission. This menu is one flat run of twenty
   * destinations with no headings, so a council's single order number dropped
   * into it would land somewhere arbitrary among nineteen others and read as a
   * bug. The HOME SCREEN is where arranging happens — it has headings, so
   * "third under My Services" means something there — and that is what the
   * order and section fields are for. Here, a council's own entries are
   * ordered among themselves, after the app's.
   *
   * A DESTINATION IS NEVER TAKEN FROM THE SERVER: a module entry only renames
   * one of the items above, and an added entry goes through openNavExtra,
   * which knows the two shapes it will accept. See navigation/residentNav.tsx.
   * ===================================================================== */
  type Entry = { key: string; label: string; icon: keyof typeof Ionicons.glyphMap; press: () => void };
  const entries: Entry[] = [
    ...menu.map((m, i) => {
      const o = m.module ? council.moduleOverride(m.module) : null;
      return {
        key: `app-${i}`,
        label: o?.label || m.label,
        icon: m.icon,
        press: () => goItem(m),
      };
    }),
    ...council.extras('menu').map((e) => ({
      key: `council-${e.id}`,
      label: e.label,
      icon: e.icon,
      // Closed FIRST, then opened, exactly as goItem does it: a drawer left
      // standing over the screen it just navigated to is how a resident ends up
      // tapping the scrim to find out whether anything happened.
      press: () => { onClose(); openNavExtra(nav.navigate as any, e); },
    })),
  ];

  // ---- Escape closes it, on the web build ----------------------------------
  // `onRequestClose` is the Android hardware back button and nothing else. On
  // the web PWA — which is how residents actually run this — there was no key
  // that dismissed the drawer at all, so a keyboard user who opened the menu was
  // stuck in it (WCAG 2.1.2, No Keyboard Trap, Level A). React Native's Modal
  // has no key handling of its own, so the listener goes on the document.
  React.useEffect(() => {
    if (!open || Platform.OS !== 'web') return;
    const onKey = (e: any) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const doc = (globalThis as any)?.document;
    doc?.addEventListener('keydown', onKey, true);
    return () => doc?.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  return (
    /* ---- Why the NAME is on the <Modal> and not on the panel ---------------
     * react-native-web's Modal renders its own full-screen `<View role="dialog"
     * aria-modal="true">` into a portal on <body>, and it does that whether or
     * not the app declares a dialog of its own. The panel below used to declare
     * a second one, so opening the menu announced TWO modal dialogs, the outer
     * one with no name at all (WCAG 4.1.2, Level A) — measured in the running
     * app, and the same on both action sheets.
     *
     * react-native-web spreads any extra props it does not recognise straight
     * through to that View, so naming the Modal names the real dialog, and the
     * panel goes back to being what it is: the box inside it. React Native's
     * own ModalProps type has never heard of aria-*, which is why the cast is
     * here and confined to this one prop.
     * -------------------------------------------------------------------- */
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}
      {...({ 'aria-label': 'Main menu' } as any)}>
      {/* The drawer IS the app's navigation, and it was a plain <View> over the
          page: no dialog role, nothing marking it modal, and the whole screen
          behind it still in the accessibility tree. A screen-reader user could
          arrow straight out of the open menu into the page it was covering with
          nothing to tell them they had left it (WCAG 4.1.2, Level A). */}
      {/* The scrim deliberately carries NO role. It is a tap-anywhere-to-close
          convenience that duplicates Escape and the panel's own destinations;
          calling it a button would both announce a control that is not one and
          nest the whole menu inside a button (which is invalid, and which
          assistive technology flattens into nonsense). */}
      {/* `focusable={false}` is the second half of that decision, and it was
          missing. Deciding the scrim has no ROLE is right; leaving it in the TAB
          ORDER is not, and React Native Web makes every Pressable focusable
          whether it says so or not. Measured with the drawer open: a full-screen
          <div tabindex="0"> with no role and no label, whose computed name was
          the entire menu run together — "Jean, GloriaHomeNotificationsService
          Requests…" — sitting in the tab order between the menu items. A
          keyboard user tabbed onto a thing that was not a control; a screen
          reader read the whole drawer aloud as one string. Click-to-close is
          unaffected: a mouse and a finger do not use tabindex. */}
      <Pressable tabIndex={-1} style={styles.scrim} onPress={onClose} /* a11y-ok: see the note above — a roleless scrim is deliberate */>
        <Pressable
          style={[styles.drawer, { paddingTop: insets.top + 20 }]}
          onPress={() => {}}
          /* `tabIndex={-1}` for the same reason as the scrim above, and it was
             missing here: react-native-web makes a Pressable focusable whether
             it asks to be or not, so this panel was a tab stop of its own whose
             computed name was the entire menu run together. It was hidden while
             the panel also declared role="dialog" — a focusable dialog reads as
             deliberate — and the moment the dialog moved onto the <Modal> where
             it belongs, what was left was an anonymous focusable div between
             the menu button and the first menu item. Its onPress exists only to
             stop a tap on the panel closing the drawer; a mouse and a finger do
             not use tabindex, so nothing about that changes. */
          tabIndex={-1}
          // NOT role="dialog" and NOT aria-modal: react-native-web's own Modal
          // wrapper above already is both, and it is now named. Declaring a
          // second dialog here is what produced two nested modal dialogs, the
          // outer of them nameless.
        >
          {/* The resident's name is the drawer's own heading. It was a plain
              <Text>, so the menu — which, while aria-modal, is the whole of
              what a screen reader can see — had no structure to navigate by at
              all (WCAG 1.3.1, Level A). */}
          <View style={styles.badge}>
            <Text accessibilityRole="header" aria-level={2} style={styles.badgeName} numberOfLines={2}>{account?.name || 'Resident'}</Text>
          </View>
          {/* ---- Why role="menu" is on a View and not on the ScrollView ------
              A `menuitem` is only valid as a child of a `menu`, and assistive
              technology drops one that is not rather than announcing it.
              role="menu" used to sit on the ScrollView, which looks right in
              the source and is wrong in the DOM: react-native-web renders a
              ScrollView as an OUTER scrolling div wrapping an inner content
              container, so the role landed on the outer div and every item
              became a grandchild. Measured on the running app: 16 menu items,
              one menu, and zero of the items owned by it. The role goes on the
              element the items are actually children of. */}
          <ScrollView style={styles.fill} contentContainerStyle={styles.scroll}>
            <View role="menu" aria-label="Council services">
              {entries.map((m) => (
                <Pressable key={m.key} accessibilityRole="menuitem" accessibilityLabel={m.label}
                  style={({ pressed }) => [styles.menuItem, pressed && styles.pressed]} onPress={m.press}>
                  <Ionicons name={m.icon} size={20} color={colors.onBrand} style={styles.iconSizedFaded} />
                  <Text style={styles.menuText}>{m.label}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="menuitem" accessibilityLabel="Sign out"
                style={({ pressed }) => [styles.menuItem, pressed && styles.pressed]} onPress={() => { onClose(); signOut(); }}>
                <Ionicons name="log-out-outline" size={20} color={colors.onBrand} style={styles.iconSizedFaded} />
                <Text style={styles.menuText}>Sign out</Text>
              </Pressable>
            </View>
            {/* OUTSIDE role="menu" on purpose. A `menuitem` is only valid as a
                child of a `menu`, and the reverse holds too: a run of plain text
                inside one is read as an item with no role. This is a note, not a
                destination, and there is nothing to press — which is also why it
                is not a Pressable: a control that leads nowhere is worse than a
                sentence (WCAG 3.2.4). */}
            {!!councillorRefusal && (
              <View style={styles.noteBox}>
                <Text style={styles.noteTitle}>Councillor papers</Text>
                <Text style={styles.noteText}>{councillorRefusal}</Text>
              </View>
            )}
          </ScrollView>
          <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
            <Text style={styles.footText}>© 2026 Big Technology Consulting</Text>
            <Text style={styles.footText}>All Rights Reserved</Text>
            <Text style={[styles.footText, styles.topPx6]}>Powered by iConcierge CRM</Text>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles(() => ({
  header: { backgroundColor: colors.brand, paddingBottom: 14, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center' },
  // 40 wide against the header's 8pt padding puts the 26pt glyph 15pt from the
  // edge of the screen — the standard leading margin, and close enough to the
  // corner that it reads as "the menu" rather than as something adrift.
  /* A real 44 by 44. This was 40 by 32 with `hitSlop={10}` on the Pressable, and
     react-native-web's Pressable ignores hitSlop entirely - so on the build
     residents actually run, the two most-pressed controls in the app were 40 by
     32 with nothing extending them. */
  iconBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  leftCluster: { flexDirection: 'row', alignItems: 'center' },
  // Width is set inline to match whatever the left cluster actually rendered.
  rightSpacer: { height: 32 },
  // Size is the council theme's (components.header.fontSize, default 18).
  title: { flex: 1, textAlign: 'center', color: colors.onBrand, fontSize: components.header.fontSize, fontWeight: '700' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', flexDirection: 'row' },
  drawer: { width: '82%', maxWidth: 360, backgroundColor: colors.brand, flex: 1 },
  badge: { alignSelf: 'center', width: 150, height: 150, borderRadius: 75, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  badgeName: { color: colors.brand, fontSize: fs(22), fontWeight: '700', textAlign: 'center' },
  // Row height is the council theme's list-row padding (default 14). The label
  // shrinks and wraps, so a long entry at 200% text size takes two lines
  // rather than running off the panel.
  menuItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: components.listRow.paddingV, paddingHorizontal: spacing(5), gap: 8, minHeight: 44 },
  menuText: { fontSize: fs(16), color: colors.onBrand, fontWeight: '500', flexShrink: 1 },
  /* On the brand panel, so the colours are the drawer's own: white for the
     heading, and the 86% white brand.ts guarantees clears 4.5:1 on ANY brand the
     readability gate accepts, for the sentence. */
  noteBox: { marginTop: spacing(3), marginHorizontal: spacing(5), paddingTop: spacing(3), borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.18)' },
  noteTitle: { color: colors.onBrand, fontSize: fs(13), fontWeight: '700', marginBottom: 4 },
  noteText: { color: colors.onBrandSubtle, fontSize: fs(12.5), lineHeight: 18 },
  footer: { alignItems: 'center', paddingTop: spacing(3), borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.18)' },
  footText: { color: 'rgba(255,255,255,0.75)', fontSize: fs(11), textAlign: 'center' },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  scroll: { paddingTop: spacing(3) },
  pressed: { backgroundColor: 'rgba(255,255,255,0.12)' },
  pressedFade: { opacity: 0.85 },
  iconSizedFaded: { width: 30, opacity: 0.9 },
  topPx6: { marginTop: 6 },
}));
