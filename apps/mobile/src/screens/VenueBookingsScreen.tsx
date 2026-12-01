import React, { useCallback, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, statusPill, tint, type, makeStyles, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { VenueBooking } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

const dt = (v?: string | null) => v ? new Date(v).toLocaleString('en-AU', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export function VenueBookingsScreen({ navigation }: AppScreenProps<'VenueBookings'>) {
  const [items, setItems] = useState<VenueBooking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tentativeOnly, setTentativeOnly] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.venueBookings()); }
    catch (e: any) { setError(e?.message || 'Could not load your bookings.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  // "My Venue Bookings" lists confirmed/live bookings; the toggle flips to the
  // "Tentative Venue Bookings" view — matching iConcierge's two list modes.
  /* A "pay within 2 hours" booking that has not been paid is still only a hold,
     so it is listed with the tentative holds, not the settled bookings
     (13 November resident testing). */
  const isHold = (b: VenueBooking) => b.status === 'tentative' || (b as any).heldForPayment === true;
  const shown = (items || []).filter((b) => tentativeOnly ? isHold(b) : !isHold(b));

  return (
    <Screen title={tentativeOnly ? 'Tentative Venue Bookings' : 'My Venue Bookings'} refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Browse Venues" onPress={() => navigation.navigate('Venues')} />
        <PillButton title="Create Booking" onPress={() => navigation.navigate('VenueSelection')} />
        <PillButton title="Book Several Spaces" onPress={() => navigation.navigate('BookSeveralSpaces')} />
        <PillButton title="Event Tickets" onPress={() => navigation.navigate('TicketEvents')} />
        <PillButton title="My Tickets" onPress={() => navigation.navigate('MyTickets')} />
        <PillButton title="Programs" onPress={() => navigation.navigate('Programs')} />
        <PillButton title={tentativeOnly ? 'Confirmed Bookings' : 'Tentative Bookings'} onPress={() => setTentativeOnly((t) => !t)} />
      </PillRow>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading your bookings…" />
      ) : shown.length === 0 ? (
        <EmptyState icon={<Ionicons name="calendar-outline" size={44} color={colors.brandLight} />}
          title={tentativeOnly ? 'No tentative holds' : 'No bookings yet'}
          body={tentativeOnly ? 'Tentative holds, and bookings waiting for payment within 2 hours, appear here.' : 'Tap “Create Booking” to book a council venue.'} />
      ) : (
        shown.map((b) => <BookingCard key={b.id} b={b} onPress={() => navigation.navigate('VenueBookingDetail', { id: b.id, reference: b.bookingNumber })} />)
      )}
    </Screen>
  );
}

function BookingCard({ b, onPress }: { b: VenueBooking; onPress: () => void }) {
  const styles = useStyles();
  /* Approved but not yet paid is not the same as booked (the November testing
     list): a booking confirmed with "pay within 2 hours" read "Approved" while
     nothing had been paid and the hold could still lapse. */
  const due = (b as any).paymentDue === true && ['approved', 'confirmed'].includes(String(b.status));
  const pill = due ? { label: 'AWAITING PAYMENT', bg: tint.orange.bg, fg: tint.orange.fg } : statusPill({ status: b.status });
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.top}>
        <View style={styles.iconBox}><Ionicons name="calendar" size={22} color={tint.blue.fg} /></View>
        <View style={styles.fill}>
          <Text style={styles.reqNo}>Booking {b.bookingNumber}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>{b.venue || 'Venue'}</Text>
          {b.seriesId && <View style={styles.seriesBadge}><Ionicons name="repeat" size={11} color={tint.teal.fg} /><Text style={styles.seriesText}>Part of a series</Text></View>}
        </View>
        <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>
      </View>
      {!!b.eventName && <Text style={styles.event}>{b.eventName}</Text>}
      <View style={styles.divider} />
      <View style={styles.bottom}>
        <View style={styles.when}>
          <View style={styles.whenCol}><Text style={styles.wLabel}>From</Text><Text style={styles.wVal}>{dt(b.startAt)}</Text></View>
          <View style={styles.whenCol}><Text style={styles.wLabel}>To</Text><Text style={styles.wVal}>{dt(b.endAt)}</Text></View>
        </View>
        {!!b.venueImage && <Image source={{ uri: b.venueImage }} style={styles.photo} resizeMode="cover" />}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.blue.bg, alignItems: 'center', justifyContent: 'center' },
  reqNo: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  seriesBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 5, alignSelf: 'flex-start', backgroundColor: tint.teal.bg, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  seriesText: { color: tint.teal.fg, fontSize: fs(11), fontWeight: '600' },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  event: { color: colors.brand, fontWeight: '600', fontSize: fs(13.5), marginTop: spacing(2) },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  bottom: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  photo: { width: 84, height: 60, borderRadius: radius.sm, backgroundColor: colors.line },
  // From and To wrap onto separate lines rather than the second one running
  // off the edge. Measured: at 320 CSS px the To column's right edge was at
  // 327px with no page scroll to reach it, and at 200% zoom eleven elements on
  // this screen were clipped (WCAG 1.4.10 Reflow, 1.4.4 Resize Text).
  when: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, rowGap: spacing(2), flexGrow: 1, flexShrink: 1, minWidth: 0 },
  whenCol: { flexShrink: 1, minWidth: 0 },
  wLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '600' },
  wVal: { color: colors.text, fontSize: fs(13), marginTop: 2, fontWeight: '600' },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.94 },
  fill: { flex: 1 },
}));
