import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { DccLogo } from '../components/DccLogo';
import { InstallPrompt, reportAppReach } from '../components/InstallPrompt';
import { portal } from '../api/portal';
import { HomeSummary } from '../api/types';
import { money } from '../util/format';
import { Lid, whenWords } from '../components/BinDays';
import { useAuth } from '../auth/AuthContext';
import { openNavExtra, useResidentNav } from '../navigation/residentNav';
import type { AppScreenProps, AppStackParamList } from '../navigation/types';
import { ResidentLanguageSync } from '../components/ResidentLanguageSync';

type Tone = keyof typeof tint;
type Row = {
  key: string;               // module key — matched against the council's app config
  label: string;
  sub: string;
  icon: keyof typeof Ionicons.glyphMap;
  tone: Tone;
  badge?: number;
  /** Reserved for elected members — see the `on()` filter below. */
  councillorOnly?: boolean;
  go: () => void;
};

export function HomeScreen({ navigation }: AppScreenProps<'Home'>) {
  const styles = useStyles();
  const [summary, setSummary] = useState<HomeSummary | null>(null);
  const [unread, setUnread] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const { isModuleOn, isCouncillor, isModuleIn, refreshModules } = useAuth();
  /* The council's own wording, arrangement and extra entries. Returns nothing
     at all for a council that has never opened the staff Navigation screen, so
     everything below is the app as shipped until somebody says otherwise.
     NOT named `nav` — that is already the navigate helper below, and the two
     reading alike in one file is how somebody wires a tile to the wrong one. */
  const council = useResidentNav();

  const load = useCallback(async () => {
    // Two independent requests, each swallowing its own failure. The unread
    // badge is not part of the summary on purpose — it is asked for on every
    // launch and has to stay cheap — and neither call is allowed to take the
    // other's tiles down with it: a Home screen that shows nothing because a
    // badge count failed is worse than a Home screen with no badge.
    await Promise.all([
      portal.summary().then(setSummary).catch(() => { /* home stays usable */ }),
      portal.notificationCount().then((r) => setUnread(r.unread || 0)).catch(() => { /* no badge, no error */ }),
    ]);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  // Once per browser per day, and only ever a counter — see InstallPrompt.tsx.
  // On Home rather than at sign-in because this is the screen a resident lands
  // on however they got here, including a launch from the home-screen icon,
  // which is the case the number exists to count.
  React.useEffect(() => { reportAppReach(); }, []);
  /* A pull-to-refresh re-reads the MENU as well as the numbers. A resident
     told "we have turned that on for you" pulls down on this screen, and
     before this it re-read two counters and nothing about what the screen
     offers. Both are rate-limited internally, so a repeated pull is cheap. */
  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([load(), refreshModules().catch(() => { /* the tiles stand */ })]);
    council.refresh();
    setRefreshing(false);
  };

  const nav = (to: keyof AppStackParamList, params?: any) => () => {
    (navigation.navigate as any)(to, params);
  };

  const services: Row[] = [
    // First tile on the screen, badged: this is the only row whose content the
    // council put there for the resident to read, so it goes where a new arrival
    // looks first rather than below the things they have to go and do.
    { key: 'notifications', label: 'Notifications', sub: 'Council updates and alerts', icon: 'notifications', tone: 'blue', badge: unread, go: nav('Notifications') },
    { key: 'councillor_requests', label: 'Councillor Requests', sub: 'Ask a question or refer a resident’s matter', icon: 'library', tone: 'blue', councillorOnly: true, go: nav('CouncillorRequests') },
    { key: 'service_requests', label: 'Service Requests', sub: 'Lodge and track requests', icon: 'clipboard', tone: 'purple', badge: summary?.requests.open, go: nav('ServiceRequests') },
    { key: 'council_forms', label: 'Council Forms', sub: 'Forms your council has published', icon: 'document-text', tone: 'teal', go: nav('FormsList') },
    { key: 'consultations', label: 'Community Consultations', sub: 'Take part in council consultations', icon: 'megaphone', tone: 'blue', go: nav('Consultations') },
    { key: 'permits', label: 'Permits', sub: 'View and apply for permits', icon: 'document-text', tone: 'green', go: nav('Permits') },
    /* Its own tile, and named for the thing rather than for the register it
       sits in: a resident looking for a parking permit looks for "parking",
       and buried one level down behind a general permit list the commonest
       thing a council issues was the hardest thing in the app to find. */
    { key: 'parking_permits', label: 'Parking Permits', sub: 'Apply, carry your permit, book a visitor day', icon: 'car', tone: 'blue', go: nav('ParkingPermits') },
    /* The sub-line says PAY, because that is what somebody opening this tile
       came to do and because a council would rather they did it here than ring
       up. It does not say "fines": a council issues a penalty notice, and the
       word on the tile is the word on the notice in their hand. */
    { key: 'infringements', label: 'Penalty Notices', sub: 'See a notice issued to you and pay it', icon: 'document-text', tone: 'purple', go: nav('MyInfringements') },
    /* The sub-line is the question people actually open it for. It does not say
       "pets": a council registers a companion animal, and the word on the tile
       is the word on the paperwork. */
    { key: 'animals', label: 'Animals', sub: 'Is my dog registered, and what is owed', icon: 'paw', tone: 'green', go: nav('MyAnimals') },
    { key: 'orders', label: 'Orders & notices', sub: 'What the council has asked me to do, and by when', icon: 'document-text', tone: 'orange', go: nav('MyOrders') },
    /* The sub-line is the question a business opens it for, and the answer to
       it is the number in the window. It does not say "food safety": a council
       inspects hairdressers, pools and cooling towers under this same program,
       and a tile that named food would read as nothing to do with them. */
    { key: 'health', label: 'My premises', sub: 'My inspections, my rating, and what it was for', icon: 'storefront', tone: 'teal', go: nav('MyPremises') },
    /* The sub-lines are the two questions these are opened with, and both are
       dates. A pool owner wants to know when the certificate runs out; a
       building owner wants to know when the statement is owed. Neither tile
       says "compliance", which is a word a council uses and an owner does
       not. */
    { key: 'pools', label: 'My pool', sub: 'When my barrier is next due, and what was found last time', icon: 'water', tone: 'blue', go: nav('MyPool') },
    { key: 'fire_safety', label: 'Fire safety', sub: 'When my annual statement is due, and what it has to cover', icon: 'flame', tone: 'red', go: nav('MyFireSafety') },
    /* "My invoices" rather than "accounts receivable", which is what the
       council's own system calls it and what nobody else on earth calls it.
       The sub-line is the question it is opened with, and the second half of it
       is the part that saves the telephone call. */
    /* Licences, accounts, bookings and memberships the council runs (14 November). */
    { key: 'council_services', label: 'Utilities, Registry & Enterprises', sub: 'Utility accounts, registrations, licences and council services', icon: 'apps', tone: 'teal', go: nav('CouncilServices') },
    { key: 'invoices', label: 'My invoices', sub: 'What I owe the council, and how to pay it or ask about it', icon: 'receipt', tone: 'orange', go: nav('MyInvoices') },
    // Named for what a resident calls it rather than for the register it reads:
    // "development applications" is the phrase on the notice stuck to the fence.
    // The sub-line says what this is and is not, because the commonest reason
    // somebody opens it is to apply, and applying happens on the state's portal.
    { key: 'development_applications', label: 'Development Applications', sub: 'Track an application and pay its fees', icon: 'business', tone: 'teal', go: nav('DevelopmentApplications') },
  ];
  const bookings: Row[] = [
    { key: 'appointments', label: 'Appointments', sub: 'Book and manage appointments with the council', icon: 'time', tone: 'blue', badge: summary?.appointments?.upcoming, go: nav('Appointments') },
    { key: 'venue_bookings', label: 'Venue Bookings', sub: 'Book council venues', icon: 'calendar', tone: 'red', go: nav('VenueBookings') },
    { key: 'waste_bookings', label: 'Waste Bookings', sub: 'Schedule a collection', icon: 'trash', tone: 'teal', go: nav('WasteBookings') },
    { key: 'waste_noticeboard', label: 'iWasteless Noticeboard', sub: 'Waste & recycling news, collection alerts', icon: 'megaphone', tone: 'teal', go: nav('WasteNoticeboard') },
  ];
  // What the ratepayer owes, said on the tile. The one question a ratepayer opens
  // this app to answer was two screens in, and the tile that should have carried it
  // was the only one on the page with nothing on it at all.
  const owing = Number(summary?.rates?.balanceOwing || 0);
  const rateAccounts = Number(summary?.rates?.accounts || 0);
  const ratesSub = owing > 0
    ? `${money(owing)} outstanding — pay now`
    : rateAccounts > 0
      ? 'Paid up to date · balance, receipts and direct debit'
      : 'Pay your rates, see your balance and receipts';
  // A property claim still with the council. Badged so somebody waiting on one can
  // see it has not been forgotten, without opening the screen to check.
  const pendingClaims = Number(summary?.propertyClaims?.pending || 0);

  /* ================== WHICH BIN GOES OUT, AND WHEN =========================
     The most asked question of any council app, answered on the tile rather
     than two screens in. It only appears where the council has kerbside rounds
     set up and this resident's property is on one: no rounds, no tile, because
     a "My Bin Days" tile that opens an apology is worse than no tile.

     The address is named only where the resident has more than one property.
     "Tomorrow, red lid" is the wrong answer if it is about the flat in the next
     suburb, and saying the address every time would be noise for the ninety
     percent who own one home. */
  const binDay = summary?.binDay;

  const details: Row[] = [
    // Rates gets its own tile rather than living two levels down under
    // Properties. Paying is the single thing most ratepayers open a council app
    // to do, and burying it behind "which property?" is how people give up and
    // ring instead.
    { key: 'rates', label: 'My Rates', sub: ratesSub, icon: 'card', tone: 'green', badge: summary?.rates?.accountsOwing, go: nav('PayRates') },
    {
      key: 'properties', label: 'My Properties',
      sub: pendingClaims > 0
        ? `View property details · ${pendingClaims} request${pendingClaims === 1 ? '' : 's'} with the council`
        : 'View property details',
      icon: 'home', tone: 'orange', badge: (summary?.properties || 0) + pendingClaims, go: nav('Properties'),
    },
    { key: 'account', label: 'My Account', sub: 'Manage your profile', icon: 'person', tone: 'yellow', go: nav('Account') },
  ];

  // Hide modules the council has switched off, and anything reserved for elected
  // members from everyone else; drop a section if it empties out. Both are
  // presentation — the councillor endpoints enforce the same rule server-side.
  /* ON, and OFFERED HERE. The second is a council's layout decision: the three
     or four things a resident does every month belong on this screen, and the
     ones they do once a decade belong in the menu where they do not push the
     common ones below the fold. A module left out of here is NOT switched off —
     it is still in the menu, its notifications still arrive and its deep links
     still open — so this filter is presentation and the one above it is access. */
  const on = (rows: Row[]) => rows.filter((r) => isModuleOn(r.key) && isModuleIn(r.key, 'home')
    && (!r.councillorOnly || isCouncillor));

  /* =======================================================================
   * THE COUNCIL'S OWN ARRANGEMENT OF THIS SCREEN.
   *
   * The three arrays above are what this app SHIPS: the tiles, their wording,
   * their icons, their badges and their three headings. All of that used to be
   * the final word, so a council that wanted a different phrase or a different
   * order needed a new build of the app — an export and a repackage of the PWA,
   * or a store resubmission and a review.
   *
   * What a council may now change, from the staff Navigation screen, is the
   * label, the line underneath, which heading a tile sits under, and the order
   * within that heading. What it may NOT change is whether a tile is here at
   * all: that is `on()` above, which is the module switch and the placement
   * map, and a menu entry must never re-open a door a switch closed.
   * See navigation/residentNav.tsx.
   *
   * THE DEFAULT ORDER IS COMPUTED RATHER THAN TYPED — heading number times a
   * hundred plus position times ten — so a council that overrides one tile's
   * order has numbers to aim between, and the ones they have not touched keep
   * the gaps the app shipped with.
   * ===================================================================== */
  type Placed = Row & { section: string; order: number };
  const shipped: Array<{ section: string; rows: Row[] }> = [
    { section: 'My Services', rows: services },
    { section: 'My Bookings', rows: bookings },
    { section: 'My Details', rows: details },
  ];
  const placed: Placed[] = [];
  shipped.forEach((group, gi) => {
    on(group.rows).forEach((r, ri) => {
      const o = council.moduleOverride(r.key);
      placed.push({
        ...r,
        label: o?.label || r.label,
        // `??` rather than `||`: a council clearing the line underneath is a
        // decision, and an empty string has to survive as an empty line.
        sub: o?.sub ?? r.sub,
        section: o?.section || group.section,
        order: o?.order ?? (gi * 100 + ri * 10),
      });
    });
  });

  /* And the council's OWN entries — a form they published, a link to their own
     page — as tiles beside the built-in ones. The id is prefixed so it can
     never collide with a module key, and the destination comes from
     openNavExtra rather than from the server. */
  council.extras('home').forEach((e) => {
    placed.push({
      key: `nav-${e.id}`,
      label: e.label,
      sub: e.sub,
      icon: e.icon,
      tone: 'blue',
      section: e.section || 'My Services',
      order: e.order,
      go: () => openNavExtra(navigation.navigate as any, e),
    });
  });

  /* The headings, in the order they are drawn. The three the app ships with
     keep their order whatever else happens — a council renaming a tile must
     not reshuffle the page — and a heading a council has invented is appended
     after them, alphabetically, so the arrangement is at least predictable. */
  const SHIPPED_SECTIONS = shipped.map((g) => g.section);
  const extraSections = [...new Set(placed.map((p) => p.section))]
    .filter((s) => !SHIPPED_SECTIONS.includes(s))
    .sort((a, b) => a.localeCompare(b));
  const sections = [...SHIPPED_SECTIONS, ...extraSections]
    .map((section) => ({
      section,
      rows: placed.filter((p) => p.section === section)
        .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label)),
    }))
    .filter((s) => s.rows.length > 0);

  return (
    <Screen title="Home" refreshing={refreshing} onRefresh={onRefresh}>
      <ResidentLanguageSync />
      <View style={styles.logoWrap}>
        <DccLogo size={72} />
      </View>

      {/* Renders nothing at all except on an iPhone or iPad, in Safari, not
          already installed, and not previously dismissed. See InstallPrompt.tsx
          for why each half of that test is there. */}
      <InstallPrompt />

      {/* ---- WHICH BIN GOES OUT, AND WHETHER THE COUNCIL SHOWS IT HERE -----
       *
       * The card used to be gated on the PROPERTIES module alone, so a council
       * that wanted the property register in the app but not a bin reminder at
       * the top of the home screen had no way to say so, and neither did one
       * whose kerbside collection is run by somebody else.
       *
       * `bin_days` is a PLACEMENT key rather than a module switch, and that is
       * the whole of the design. It has no screen of its own and no menu
       * destination that would work, because the bin calendar opens against a
       * property; and switching it off must close no door. Off the home screen
       * the calendar is still reached from the property, which is what makes
       * this a decision about the home screen and nothing else.
       *
       * It defaults to ON, so no council's app changes until somebody turns it
       * off on the Resident App screen. */}
      {binDay && isModuleOn('properties') && isModuleIn('bin_days', 'home') && (
        <Pressable accessibilityRole="button"
          accessibilityLabel={`My bin days. ${whenWords(binDay.date)}, ${binDay.bins.map((b) => `${b.lidColourName} lid ${b.shortName}`).join(', ')}`
            + `${binDay.ofProperties > 1 ? `, at ${binDay.address}` : ''}`}
          style={({ pressed }) => [styles.binTile, pressed && styles.pressed]}
          onPress={() => navigation.navigate('BinCalendar', { id: binDay.propertyId, address: binDay.address })}>
          <View style={styles.binIcon}><Ionicons name="trash" size={20} color={tint.teal.fg} /></View>
          <View style={styles.fill}>
            <Text style={styles.binWhen}>{whenWords(binDay.date)}</Text>
            {/* The lid swatches are marked decorative and every one of them is
                named in words beside it, because one man in twelve cannot tell
                the red lid from the green one (WCAG 1.4.1). */}
            <View style={styles.binBins}>
              {binDay.bins.map((b, i) => (
                <View key={i} style={styles.binChip}>
                  <Lid colour={b.lidColour} size={11} />
                  <Text style={styles.binChipText}>{b.shortName}</Text>
                </View>
              ))}
            </View>
            {binDay.ofProperties > 1 && <Text style={styles.binAddr} numberOfLines={1}>{binDay.address}</Text>}
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
        </Pressable>
      )}

      {/* ============ THERE IS NO "REPORT A PROBLEM" TILE HERE, DELIBERATELY ===
          One was added: a full-width brand-coloured action below the bin tile,
          going straight into the natural-language intake, which took the
          report-a-defect journey from eleven or twelve taps down to four.

          The product owner removed it, having seen it on the screen. That is a
          judgement about how much of a resident's home screen one module should
          claim, and it is hers to make: this screen is the app's contents page
          for every module a council switches on, and a second, louder door into
          one of them pushes the other twelve down the page.

          WHAT WAS KEPT, so the finding behind the tile is not simply undone.
          Reporting a problem is still reached from the Service Requests row in
          My Services, and the two changes that did most of the work are
          untouched: the intake screen opens with the cursor already in the
          description box, and the photo step offers the CAMERA first rather than
          opening the photo library and leaving a resident standing over a pothole
          to find "Take Photo" inside a picker. The journey is longer than four
          taps again; it is not back to eleven.

          IF THIS IS EVER RECONSIDERED, the thing to reconsider is the Service
          Requests row rather than a second tile. That row opens a LIST of
          requests already lodged, which is the wrong first screen for somebody
          who has come here to report something, and it was the real cause of the
          eleven taps. */}

      {sections.map((s) => <Section key={s.section} title={s.section} rows={s.rows} />)}
    </Screen>
  );
}

function Section({ title, rows }: { title: string; rows: Row[] }) {
  const styles = useStyles();
  if (rows.length === 0) return null;
  return (
    <View style={styles.top2}>
      {/* A section heading in the accessibility tree as well as on screen. The
          Home screen is the resident app's contents page and these three lines
          are its structure; without the role the whole screen was one flat run
          of eleven buttons under a single "Home" heading. */}
      {/* `aria-level` is not optional here. React Native Web renders EVERY
          `accessibilityRole="header"` as aria-level 1, so three section titles
          under the screen's own heading came out as four competing level-1
          headings — measured, and worse than the flat run they replaced,
          because a heading list that says the page has four titles is a lie
          rather than an omission. */}
      <Text accessibilityRole="header" aria-level={2} style={styles.sectionTitle}>{title.toUpperCase()}</Text>
      {/* The accessible name is built rather than left to the rendered text,
          because the badge is the FIRST thing in the row: without it the
          notifications tile announced as "2 Notifications Council updates and
          alerts" — a bare number ahead of the thing it counts. */}
      {rows.map((r, i) => (
        <Pressable accessibilityRole="button" key={i} onPress={r.go}
          accessibilityLabel={`${r.label}. ${r.sub}${typeof r.badge === 'number' && r.badge > 0 ? `. ${r.badge} waiting` : ''}`}
          style={({ pressed }) => [styles.row, pressed && styles.pressedFade]}>
          <View style={[styles.iconBox, { backgroundColor: tint[r.tone].bg }]}>
            <Ionicons name={r.icon} size={24} color={tint[r.tone].fg} />
            {typeof r.badge === 'number' && r.badge > 0 && (
              <View style={styles.badge}><Text style={styles.badgeText}>{r.badge > 99 ? '99+' : r.badge}</Text></View>
            )}
          </View>
          <View style={styles.fill}>
            <Text style={styles.rowLabel}>{r.label}</Text>
            <Text style={styles.rowSub}>{r.sub}</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.textDim} />
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  logoWrap: { alignItems: 'center', paddingVertical: spacing(4) },
  sectionTitle: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: spacing(3), marginLeft: 2 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3),
    ...shadow.card,
  },
  iconBox: { width: 50, height: 50, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { ...type.h3, color: colors.text },
  rowSub: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  badge: { position: 'absolute', top: -6, right: -6, backgroundColor: colors.brand, borderRadius: 10, minWidth: 20, height: 20, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeText: { color: colors.onBrand, fontSize: fs(11), fontWeight: '800' },
  binTile: {
    flexDirection: 'row', alignItems: 'center', gap: 13,
    backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(4),
    borderLeftWidth: 4, borderLeftColor: tint.teal.fg, ...shadow.card,
  },
  binIcon: { width: 42, height: 42, borderRadius: 11, backgroundColor: tint.teal.bg, alignItems: 'center', justifyContent: 'center' },
  binWhen: { ...type.h3, color: colors.text },
  binBins: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 5 },
  binChip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  binChipText: { color: colors.textDim, fontSize: fs(12.5), fontWeight: '700' },
  binAddr: { color: colors.textDim, fontSize: fs(12), marginTop: 4 },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.92 },
  fill: { flex: 1 },
  top2: { marginTop: spacing(2) },
  pressedFade: { opacity: 0.9 },
  /* The four styles for the report-a-problem tile are gone with the tile itself.
     See the long note where it used to sit, above My Services: it was removed on
     the product owner's judgement, not because it stopped working, and a dead
     style left behind would have it quietly reappear the next time somebody
     wondered what `reportTile` was for. */
}));
