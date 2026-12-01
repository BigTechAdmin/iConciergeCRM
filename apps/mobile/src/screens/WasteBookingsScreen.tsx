import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, tint, makeStyles, status, fs } from '../theme';
import { Banner, EmptyState, Loading } from '../components/ui';
import { PillButton, PillRow } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { prettyStatus } from '../util/format';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

const d = (v?: string | null) => v ? new Date(v).toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) : 'To be scheduled';

// A function, not a table: it reads the live theme each time, so a council
// theme that arrives while the app is open recolours these pills too.
const STATUS = (): Record<string, { label: string; bg: string; fg: string }> => ({
  draft: { label: 'Draft', bg: status.final.bg, fg: status.final.fg },
  requested: { label: 'Requested', bg: status.draft.bg, fg: status.pending.fg },
  scheduled: { label: 'Scheduled', bg: status.new.bg, fg: status.new.fg },
  collected: { label: 'Collected', bg: status.active.bg, fg: status.ok.fg },
  cancelled: { label: 'Cancelled', bg: status.final.bg, fg: status.final.fg },
});
/** An unrecognised status used to reach the resident spelled exactly as the
 *  database spells it ("awaiting_collection"). Tidy it into English instead. */
const pillFor = (s: string) => STATUS()[s] || { label: prettyStatus(s), bg: status.final.bg, fg: status.final.fg };

export function WasteBookingsScreen({ navigation }: AppScreenProps<'WasteBookings'>) {
  const styles = useStyles();
  const { isModuleOn } = useAuth();
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setError(null); setItems(await portal.wasteBookings()); }
    catch (e: any) { setError(e?.message || 'Could not load your bookings.'); setItems([]); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  return (
    <Screen title="Waste Bookings" refreshing={refreshing} onRefresh={onRefresh}>
      <PillRow>
        <PillButton title="Book a collection" onPress={() => navigation.navigate('NewWasteBooking', {})} />
        {/* 21d: a carry-out collection for a household that cannot take its bins out. */}
        <PillButton title="Assisted bin service" onPress={() => navigation.navigate('AssistedBins')} />
        {/* 24: an extra, larger or smaller bin, or an extra bin given back. */}
        <PillButton title="My bins" onPress={() => navigation.navigate('BinChanges')} />
        {/* The noticeboard is a module of its own and a council can switch it
            off. Drawn unconditionally, this was a door the council had already
            closed: the Home tile and the drawer entry both disappear with the
            module, and this shortcut alone still walked the resident into a
            screen whose endpoints refuse. */}
        {isModuleOn('waste_noticeboard') && (
          <PillButton title="iWasteless Noticeboard" onPress={() => navigation.navigate('WasteNoticeboard')} />
        )}
      </PillRow>
      <Banner kind="error">{error}</Banner>
      {items === null ? (
        <Loading label="Loading your bookings…" />
      ) : items.length === 0 ? (
        <EmptyState icon={<Ionicons name="trash-outline" size={44} color={colors.brandLight} />}
          title="No collections booked"
          body={isModuleOn('waste_noticeboard')
            ? 'Tap “Book a collection” to schedule a bulky or hard-waste pickup, or browse the iWasteless Noticeboard.'
            : 'Tap “Book a collection” to schedule a bulky or hard-waste pickup.'} />
      ) : (
        items.map((b) => {
          const pill = pillFor(b.status);
          return (
            <Pressable accessibilityRole="button" key={b.id} onPress={() => navigation.navigate('WasteBookingDetail', { id: b.id, reference: b.bookingNumber })} style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
              <View style={styles.top}>
                <View style={styles.iconBox}><Ionicons name="trash" size={22} color={tint.teal.fg} /></View>
                <View style={styles.fill}>
                  <Text style={styles.reqNo}>{b.type || 'Collection'}</Text>
                  <Text style={styles.subtitle} numberOfLines={2}>{b.location || 'Address on file'}</Text>
                  {b.iwasteless && <View style={styles.tagRow}><Ionicons name="leaf" size={11} color={tint.teal.fg} /><Text style={styles.tagText}>Listed on iWasteless</Text></View>}
                </View>
                <View style={[styles.pill, { backgroundColor: pill.bg }]}><Text style={[styles.pillText, { color: pill.fg }]}>{pill.label}</Text></View>
              </View>
              <View style={styles.divider} />
              <View style={styles.metaRow}>
                <Text style={styles.meta}><Ionicons name="calendar-outline" size={12} color={colors.textDim} /> {d(b.collectionDate)}</Text>
                <Text style={styles.meta}>{b.bookingNumber}</Text>
                {Number(b.itemCount) > 0 && <Text style={styles.meta}>{b.itemCount} item{b.itemCount === 1 ? '' : 's'}</Text>}
                {b.chargeable && Number(b.feeAmount) > 0 && <Text style={styles.meta}>Fee ${Number(b.feeAmount).toFixed(2)}</Text>}
              </View>
            </Pressable>
          );
        })
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBox: { width: 44, height: 44, borderRadius: 10, backgroundColor: tint.teal.bg, alignItems: 'center', justifyContent: 'center' },
  reqNo: { fontSize: fs(16), fontWeight: '600', color: colors.text },
  subtitle: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 5, alignSelf: 'flex-start', backgroundColor: tint.teal.bg, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  tagText: { color: tint.teal.fg, fontSize: fs(11), fontWeight: '600' },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(11), fontWeight: '600' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  meta: { color: colors.textDim, fontSize: fs(12.5) },
  /* moved from inline styles (Styling R3) */
  pressed: { opacity: 0.94 },
  fill: { flex: 1 },
}));
