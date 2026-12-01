import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { Calendar, ymd } from '../components/Calendar';
import { portal } from '../api/portal';
import { VenueOpenings } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

const time = (v: string) => new Date(v).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).toLowerCase();

export function VenueAvailabilityScreen({ route, navigation }: AppScreenProps<'VenueAvailability'>) {
  const styles = useStyles();
  const { id, name } = route.params;
  const now = new Date();
  const [month, setMonth] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [slots, setSlots] = useState<Array<{ startAt: string; endAt: string }>>([]);
  // Which days the venue can be booked on at all, from the server. A day with no
  // bookings is not the same as a day that is free: this screen used to announce
  // "no bookings — the day is free" for Sundays a field never opens, and for dates
  // inside the venue's notice period, and then offered to book them.
  const [openings, setOpenings] = useState<VenueOpenings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const first = new Date(month.y, month.m, 1);
      const last = new Date(month.y, month.m + 1, 0);
      const [r, op] = await Promise.all([
        portal.venueCalendar(id, first.toISOString(), new Date(month.y, month.m + 1, 1).toISOString()),
        portal.venueOpenings(id, ymd(first), ymd(last)).catch(() => null),
      ]);
      setSlots(r.slots || []); setOpenings(op); setError(null);
    } catch (e: any) { setError(e?.message || 'Could not load availability.'); }
    finally { setLoading(false); }
  }, [id, month]);
  useEffect(() => { load(); }, [load]);

  // day → count of bookings (for the calendar dots)
  const markers = useMemo(() => {
    const m: Record<string, number> = {};
    for (const s of slots) { const k = ymd(new Date(s.startAt)); m[k] = (m[k] || 0) + 1; }
    return m;
  }, [slots]);

  const daySlots = selected ? slots.filter((s) => ymd(new Date(s.startAt)) === selected).sort((a, b) => a.startAt.localeCompare(b.startAt)) : [];
  const day = selected ? (openings?.days.find((d) => d.date === selected) || null) : null;
  // Only offer to book a day the server says can be booked.
  const canBookSelected = !selected || !day || day.bookable;

  return (
    <Screen title={`Availability — ${name || 'Venue'}`}
      footer={canBookSelected
        ? <Button title={selected ? 'Book on this day' : 'Book this venue'} onPress={() => navigation.navigate('NewVenueBooking', { venueId: id, venueName: name, date: selected || undefined })} />
        : <Button title="Choose another day" variant="ghost" onPress={() => setSelected(null)} />}>
      <Banner kind="error">{error}</Banner>
      <Text style={styles.hint}>Days with a dot already have bookings. Tap a day and its booked times show here, above the calendar.</Text>
      {/* The chosen day's bookings sit ABOVE the calendar, by the date that was
          tapped, rather than below the whole month where they had to be
          scrolled to (the November testing list). */}
      {selected && (
        <View style={styles.dayPanel}>
          <Text style={styles.section}>{new Date(selected + 'T00:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: '2-digit', month: 'long' }).toUpperCase()}</Text>
          {day && !day.bookable ? (
            <Banner kind="info">{day.reason}</Banner>
          ) : daySlots.length === 0 ? (
            <View style={styles.freeRow}>
              <Ionicons name="checkmark-circle" size={18} color={tint.green.fg} />
              <Text style={styles.freeText}>No bookings — the day is free{day?.openTime ? ` (open ${day.openTime}–${day.closeTime})` : ''}.</Text>
            </View>
          ) : (
            daySlots.map((s, i) => (
              <View key={i} style={styles.slot}>
                <Ionicons name="lock-closed" size={15} color={colors.textDim} />
                <Text style={styles.slotText}>Booked {time(s.startAt)} – {time(s.endAt)}</Text>
              </View>
            ))
          )}
        </View>
      )}
      <Calendar month={month} onMonthChange={setMonth} selected={selected} onSelect={setSelected} markers={markers} />
      {loading && <View style={styles.top2}><Loading label="Loading…" /></View>}

    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  hint: { color: colors.textDim, fontSize: fs(12.5), marginBottom: spacing(3), lineHeight: 17 },
  section: { ...type.label, color: colors.brand, letterSpacing: 0.6, marginBottom: spacing(2) },
  slot: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.brandChip, borderRadius: radius.sm, paddingHorizontal: spacing(3), paddingVertical: spacing(3), marginBottom: spacing(2) },
  slotText: { color: colors.text, fontSize: fs(14), fontWeight: '600' },
  freeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: spacing(2) },
  freeText: { color: tint.green.fg, fontSize: fs(14), fontWeight: '600' },
  dayPanel: { marginBottom: spacing(3), padding: spacing(3), borderRadius: radius.md, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line },
  /* moved from inline styles (Styling R3) */
  top2: { marginTop: spacing(2) },
}));
