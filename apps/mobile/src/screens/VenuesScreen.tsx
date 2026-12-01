import React, { useCallback, useEffect, useState } from 'react';
import { Image, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { Venue } from '../api/types';
import { amenityIcon, amenityLabel } from '../util/venue';
import type { AppScreenProps } from '../navigation/types';

export function VenuesScreen({ navigation }: AppScreenProps<'Venues'>) {
  const styles = useStyles();
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<Venue | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setVenues(await portal.venues()); }
    catch (e: any) { setError(e?.message || 'Could not load venues.'); setVenues([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const list = (venues || []).filter((v) => !q.trim() || `${v.name} ${v.locationText || ''}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    // "Venue Bookings" is what the Home tile, the drawer and the staff module
    // toggle all call this, so it is what the screen is called. It read "Fields
    // & Venues" — a second name for the same thing, and one a resident has no
    // way to connect back to the tile they just tapped.
    <Screen title="Venue Bookings" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="My Venue Bookings" onPress={() => navigation.navigate('VenueBookings')} />
        <PillButton title="Sportsground seasons" onPress={() => navigation.navigate('SportsgroundSeasons')} />
        <PillButton title="Library loans" onPress={() => navigation.navigate('LibraryLoans')} />
        <PillButton title="Documents to sign" onPress={() => navigation.navigate('Signing')} />
      </PillRow>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.textDim} />
        {/* A search box with no caption at all: its only name was a
            placeholder, which is gone the moment anything is typed (WCAG
            4.1.2 / 3.3.2). */}
        <TextInput accessibilityLabel="Search venues by name" value={q} onChangeText={setQ} placeholder="Venue name" placeholderTextColor={colors.textDim} style={styles.search} />
        {!!q && <Pressable accessibilityRole="button" accessibilityLabel="Clear the venue search" onPress={() => setQ('')}><Ionicons name="close" size={18} color={colors.textDim} /></Pressable>}
      </View>

      <Banner kind="error">{error}</Banner>
      {venues === null ? (
        <Loading label="Loading venues…" />
      ) : list.length === 0 ? (
        <EmptyState icon={<Ionicons name="business-outline" size={44} color={colors.brandLight} />} title="No venues" body={q ? 'No venues match your search.' : 'No venues are available to book right now.'} />
      ) : (
        list.map((v) => <VenueCard key={v.id} v={v} onPress={() => setSheet(v)} />)
      )}
      <VenueActionSheet venue={sheet} onClose={() => setSheet(null)}
        onBook={(v) => { setSheet(null); navigation.navigate('NewVenueBooking', { venueId: v.id, venueName: v.name }); }}
        onAvailability={(v) => { setSheet(null); navigation.navigate('VenueAvailability', { id: v.id, name: v.name }); }}
        onDetails={(v) => { setSheet(null); navigation.navigate('VenueDetail', { id: v.id, name: v.name }); }} />
    </Screen>
  );
}

function VenueActionSheet({ venue, onClose, onBook, onAvailability, onDetails }: { venue: Venue | null; onClose: () => void; onBook: (v: Venue) => void; onAvailability: (v: Venue) => void; onDetails: (v: Venue) => void }) {
  const styles = useStyles();
  // ---- Escape closes it, on the web build -----------------------------------
  // The same listener the drawer menu in AppHeader carries, for the same reason.
  // `onRequestClose` is the Android hardware back button and nothing else, and
  // React Native's Modal handles no keys of its own, so on the PWA residents
  // actually run there was no key that dismissed this sheet at all: a keyboard
  // user who opened it was stuck in it (WCAG 2.1.2, No Keyboard Trap, Level A).
  // The hook sits above the early return so its position never changes between
  // renders.
  useEffect(() => {
    if (!venue || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const doc = (globalThis as { document?: Document }).document;
    doc?.addEventListener('keydown', onKey, true);
    return () => doc?.removeEventListener('keydown', onKey, true);
  }, [venue, onClose]);

  if (!venue) return null;
  const v = venue;
  const rows: Array<{ label: string; icon: keyof typeof Ionicons.glyphMap; onPress: () => void }> = [
    { label: 'Book this venue', icon: 'calendar-outline', onPress: () => onBook(v) },
    { label: 'Check venue availability', icon: 'time-outline', onPress: () => onAvailability(v) },
    { label: 'View venue photos & details', icon: 'image-outline', onPress: () => onDetails(v) },
  ];
  return (
    /* The NAME goes on the Modal, not on the panel: react-native-web renders
       its own full-screen `role="dialog" aria-modal="true"` View into a portal
       whatever the app does, so declaring a second dialog inside it announced
       two nested modal dialogs with the outer one nameless (WCAG 4.1.2). See
       the same change in components/AppHeader.tsx. */
    <Modal visible transparent animationType="slide" onRequestClose={onClose}
      {...({ 'aria-label': `Actions for ${v.name}` } as any)}>
      {/* The scrim carries NO role, exactly as AppHeader's does. It is a
          tap-anywhere-to-close convenience that duplicates Escape and the
          Cancel row; calling it a button announced a control that is not one
          AND nested this whole sheet, its title and every row, inside a button,
          which is invalid and which assistive technology flattens into one run
          of nonsense (WCAG 4.1.2, Level A). `tabIndex={-1}` is the other half:
          React Native Web makes every Pressable focusable whether it asks to be
          or not, so without it the scrim stays a full-screen tab stop that does
          nothing. A mouse and a finger do not use tabindex, so click-to-close is
          unaffected. */}
      <Pressable tabIndex={-1} style={styles.scrim} onPress={onClose} /* a11y-ok: a roleless scrim is deliberate, see the note above */>
        {/* The dialog and its name are on the <Modal> above. `tabIndex={-1}`
            stays for the same reason as the scrim: this panel's onPress exists
            only to stop a tap on the sheet closing it, so it must not also be a
            tab stop that appears to be a control and does nothing. */}
        <Pressable tabIndex={-1} style={styles.sheet} onPress={() => {}} /* a11y-ok: the dialog and its name are on the <Modal>; this panel's onPress only stops a tap on the sheet closing it, so it is neither a control nor a tab stop */>
          {/* The sheet is the whole of what a screen reader can see while it is
              open, and the venue's name was a plain <Text>: no heading, so no
              structure to navigate by (WCAG 1.3.1, Level A). */}
          <Text accessibilityRole="header" aria-level={2} style={styles.sheetTitle} numberOfLines={1}>{v.name}</Text>
          {/* The rows are a menu of actions. A `menuitem` is only valid inside a
              `menu`, so the container carries the role and the items are its
              direct children. */}
          <View role="menu" aria-label={`Actions for ${v.name}`}>
            {rows.map((r, i) => (
              <Pressable accessibilityRole="menuitem" key={i} accessibilityLabel={r.label} onPress={r.onPress} style={({ pressed }) => [styles.sheetRow, pressed && styles.pressed]}>
                <Ionicons name={r.icon} size={22} color={colors.brand} style={styles.hspacerPx30} />
                <Text style={styles.sheetRowText}>{r.label}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.sheetCancel}><Text style={styles.sheetCancelText}>Cancel</Text></Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function VenueCard({ v, onPress }: { v: Venue; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.card, pressed && styles.pressedFade]}>
      {v.heroImage ? (
        <Image source={{ uri: v.heroImage }} style={styles.hero} resizeMode="cover" />
      ) : (
        <View style={[styles.hero, styles.heroFallback]}><Ionicons name="business" size={40} color={colors.brandLight} /></View>
      )}
      <View style={styles.pad4}>
        <Text style={styles.name}>{v.name}</Text>
        {!!v.locationText && <View style={styles.locRow}><Ionicons name="location" size={13} color={colors.brand} /><Text style={styles.loc}>{v.locationText}</Text></View>}
        <View style={styles.chips}>
          {v.capacity != null && <Chip icon="people-outline" label={`Capacity: ${v.capacity}`} />}
          {(v.amenities || []).slice(0, 6).map((a) => <Chip key={a} icon={amenityIcon(a)} label={amenityLabel(a)} />)}
        </View>
      </View>
    </Pressable>
  );
}

function Chip({ icon, label }: { icon: keyof typeof Ionicons.glyphMap; label: string }) {
  const styles = useStyles();
  return (
    <View style={styles.chip}>
      <Ionicons name={icon} size={13} color={tint.blue.fg} />
      <Text style={styles.chipText}>{label}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  searchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 12, marginBottom: spacing(3) },
  search: { flex: 1, paddingVertical: 11, fontSize: fs(15), color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: radius.md, overflow: 'hidden', marginBottom: spacing(3), ...shadow.card },
  hero: { width: '100%', height: 150, backgroundColor: colors.brandDim },
  heroFallback: { alignItems: 'center', justifyContent: 'center' },
  name: { ...type.h3, color: colors.text },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  loc: { color: colors.textDim, fontSize: fs(13) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing(3) },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: tint.blue.bg, borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 4 },
  chipText: { color: tint.blue.fg, fontSize: fs(11.5), fontWeight: '600' },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing(4), paddingBottom: spacing(8) },
  sheetTitle: { ...type.h3, color: colors.brand, textAlign: 'center', marginBottom: spacing(3) },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, paddingHorizontal: spacing(2), borderRadius: radius.sm },
  sheetRowText: { ...type.body, color: colors.text, fontWeight: '600' },
  sheetCancel: { marginTop: spacing(3), paddingVertical: 14, alignItems: 'center', backgroundColor: colors.bg, borderRadius: radius.pill },
  sheetCancelText: { color: colors.textDim, fontWeight: '700' },
  /* moved from inline styles (Styling R3) */
  pressed: { backgroundColor: colors.brandDim },
  hspacerPx30: { width: 30 },
  pressedFade: { opacity: 0.94 },
  pad4: { padding: spacing(4) },
}));
