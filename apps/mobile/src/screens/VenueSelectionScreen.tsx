import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { FieldLabel, TypeAhead } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { Venue, VenueLookups } from '../api/types';
import { amenityLabel } from '../util/venue';
import type { AppScreenProps } from '../navigation/types';

export function VenueSelectionScreen({ navigation }: AppScreenProps<'VenueSelection'>) {
  const styles = useStyles();
  const [allVenues, setAllVenues] = useState<Venue[] | null>(null);
  const [results, setResults] = useState<Venue[] | null>(null);
  const [lookups, setLookups] = useState<VenueLookups>({ eventTypes: [], facilityTypes: [] });
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  // step 1: how to choose
  const [mode, setMode] = useState<'select' | 'search' | null>(null);
  /* THE COMMON ANSWER ARRIVES ALREADY TICKED.
   *
   * This started as `null`, so the first thing a resident met after pressing
   * "Create Booking" was a near-empty screen asking a question with no answer
   * and a greyed-out Continue: two taps and most of a blank page before a single
   * venue appeared. Browsing is what nearly everyone wants, because a council has
   * a dozen halls rather than a thousand, and searching is the refinement for the
   * few who already know what they are after.
   *
   * The question stays, because the search branch is genuinely useful and taking
   * the screen out altogether is a larger change than this one. It just arrives
   * answered: Continue is live on landing, and the disabled state below still
   * covers the case where somebody unticks their way back to nothing. */
  const [choice, setChoice] = useState<'select' | 'search' | null>('select');
  // Venue Booking Details (search criteria) — matches iConcierge exactly.
  const [venueType, setVenueType] = useState<string | null>(null);
  const [attendees, setAttendees] = useState('');
  const [eventType, setEventType] = useState<string | null>(null);
  const [facility, setFacility] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      const [vs, lk] = await Promise.all([portal.venues(), portal.venueLookups().catch(() => ({ eventTypes: [], facilityTypes: [] }))]);
      setAllVenues(vs); setResults(vs); setLookups(lk);
    } catch (e: any) { setError(e?.message || 'Could not load venues.'); setAllVenues([]); setResults([]); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Carry the chosen criteria (event type + attendees) into the booking wizard so
  // the resident doesn't re-enter them.
  const pick = (v: Venue) => navigation.navigate('NewVenueBooking', {
    venueId: v.id, venueName: v.name,
    eventType: eventType || undefined, attendees: attendees ? Number(attendees) : undefined,
  });

  // Prefer the council's managed lookups (which include "Select all"); fall back to
  // the venues' own categories if the lookup is empty.
  const venueTypes = (lookups.venueTypes && lookups.venueTypes.length)
    ? lookups.venueTypes
    : Array.from(new Set(((allVenues || []).map((v) => v.category || '').filter(Boolean)) as string[]));
  const facilityTypes = lookups.facilityTypes || [];

  const runSearch = async () => {
    setSearching(true); setError(null);
    try {
      const vs = await portal.venues({
        venueType: venueType || undefined, facilityType: facility || undefined,
        eventType: eventType || undefined, attendees: attendees || undefined,
      });
      setResults(vs); setSearched(true);
    } catch (e: any) { setError(e?.message || 'Could not search venues.'); }
    finally { setSearching(false); }
  };

  if (allVenues === null) return <Screen title="Venue Selection" scroll={false}><Loading label="Loading…" /></Screen>;

  // Step 1 — choose how to find a venue (mirrors the iConcierge chooser).
  if (!mode) {
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>} title="Venue Selection"
        footer={<View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          {/* Disabled until one of the two options is ticked. It used to be a
              live button wired to `choice && setMode(choice)`, so tapping it
              with nothing chosen did nothing at all and said nothing either —
              a screen that simply refuses to move on reads as a broken app
              rather than as a question still to answer. Dimming it is kinder
              than an error message here, because the thing that is missing is
              the only thing on the screen. */}
          <Button title="Continue" disabled={!choice} onPress={() => choice && setMode(choice)} style={styles.flex1_4} />
        </View>}>
        <Text style={styles.prompt}>Please choose one of the following options:</Text>
        {/* Two ways to reach a venue, one of which is chosen: a named radio
            group, so the pair is announced as one question with an answer
            rather than as two buttons whose tick is a fill colour. */}
        <View accessibilityRole="radiogroup" accessibilityLabel="How would you like to find a venue?">
          <CheckOpt label="Select a venue" on={choice === 'select'} onPress={() => setChoice('select')} />
          <CheckOpt label="Search for a venue" on={choice === 'search'} onPress={() => setChoice('search')} />
        </View>
      </Screen>
    );
  }

  const list = results || [];
  return (
    <Screen title={mode === 'select' ? 'Select a venue' : 'Venue Booking Details'}
      footer={<Button title="Change option" variant="ghost" onPress={() => { setMode(null); setResults(allVenues); setSearched(false); }} />}>
      <Banner kind="error">{error}</Banner>

      {mode === 'search' && (
        <View style={styles.filters}>
          <Text style={styles.hint}>Tell us about your booking and we’ll find venues that fit.</Text>
          <View style={styles.spacer2} />
          <FieldLabel>Venue type</FieldLabel>
          <TypeAhead label="Venue type" value={venueType} onChange={setVenueType} options={venueTypes} placeholder="e.g. Hall, Meeting room, Theatre" />
          <View style={styles.spacer2} />
          <FieldLabel>No. of attendees</FieldLabel>
          <TextInput accessibilityLabel="No. of attendees" value={attendees} onChangeText={setAttendees} placeholder="e.g. 50" placeholderTextColor={colors.textDim} keyboardType="numeric" style={styles.input} />
          <View style={styles.spacer2} />
          <FieldLabel>Event type</FieldLabel>
          <TypeAhead label="Event type" value={eventType} onChange={setEventType} options={lookups.eventTypes || []} placeholder="Any event type" />
          <View style={styles.spacer2} />
          <FieldLabel>Facility type</FieldLabel>
          <TypeAhead label="Facility type" value={facility} onChange={setFacility} options={facilityTypes} placeholder="Any facility type" />
          <View style={styles.spacer3} />
          <Button title={searching ? 'Searching…' : 'Search venues'} onPress={runSearch} busy={searching} />
          {searched && <Text style={styles.count}>{list.length} venue{list.length === 1 ? '' : 's'} match your criteria</Text>}
        </View>
      )}

      {(mode === 'select' || searched) && list.map((v) => (
        <Pressable accessibilityRole="button" key={v.id} onPress={() => pick(v)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <View style={styles.fill}>
            <Text style={styles.rowName}>{v.name}</Text>
            {/* "Hall · Hall · Capacity 250". A venue carries both a category and
                a facility type, and for most of them they are the same word, so
                the line said it twice: Memorial Hall read "Hall · Hall", the
                sports fields read "Field · Field" and the meeting rooms read
                "Room · Room", while Town Hall — whose two values differ — read
                correctly. De-duplicated on the words rather than on the fields,
                because which of the two is redundant depends on the venue. */}
            <Text style={styles.rowMeta}>{[v.category, v.facilityType, v.capacity != null ? `Capacity ${v.capacity}` : '', v.locationText]
              .filter(Boolean)
              .filter((part, i, all) => all.findIndex((x) => String(x).toLowerCase() === String(part).toLowerCase()) === i)
              .join(' · ')}</Text>
            {!!(v.amenities || []).length && <Text style={styles.rowAmen} numberOfLines={1}>{v.amenities.slice(0, 4).map(amenityLabel).join(' · ')}</Text>}
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.textDim} />
        </Pressable>
      ))}
      {(mode === 'select' || searched) && list.length === 0 && <Text style={styles.empty}>No venues match — adjust your criteria.</Text>}
    </Screen>
  );
}

function CheckOpt({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const styles = useStyles();
  return (
    // Whether this option was ticked lived entirely in the fill colour of the
    // little square (WCAG 1.4.1), and React Native Web 0.19 maps no part of
    // accessibilityState, so it was absent from the accessibility tree too
    // (WCAG 4.1.2). aria-checked is written out by hand for the web build.
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: on }} aria-checked={on} onPress={onPress} style={styles.opt}>
      <View style={[styles.box, on && styles.boxOn]}>{on && <Ionicons name="checkmark" size={15} color={colors.onBrand} />}</View>
      <Text style={styles.optText}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  prompt: { color: colors.text, fontWeight: '700', fontSize: fs(14), marginBottom: spacing(3) },
  opt: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  box: { width: 24, height: 24, borderRadius: 5, borderWidth: 2, borderColor: colors.brandLight, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  boxOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  optText: { ...type.body, color: colors.text },
  filters: { marginBottom: spacing(3) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text },
  count: { color: colors.textDim, fontSize: fs(12.5), marginTop: spacing(2), fontWeight: '600' },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 17 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginBottom: spacing(2) },
  rowName: { ...type.h3, color: colors.text, fontSize: fs(15) },
  rowMeta: { color: colors.textDim, fontSize: fs(12.5), marginTop: 2 },
  rowAmen: { color: tint.blue.fg, fontSize: fs(11.5), marginTop: 3 },
  empty: { color: colors.textDim, fontSize: fs(14), textAlign: 'center', paddingVertical: spacing(4) },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  spacer2: { height: spacing(2) },
  spacer3: { height: spacing(3) },
  pressed: { backgroundColor: colors.brandDim },
}));
