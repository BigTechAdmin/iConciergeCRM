import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { VenueBookingDetail, VenueTimeSlot } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

const DURATIONS = (() => { const o: { value: string; label: string }[] = []; for (let m = 60; m <= 600; m += 30) { const h = Math.floor(m / 60), r = m % 60; o.push({ value: String(m), label: r ? `${h}h ${r}m` : `${h} hour${h === 1 ? '' : 's'}` }); } return o; })();
const dateOf = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const hhmm = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}`; };

type Scope = 'this' | 'following' | 'all';

export function EditVenueBookingScreen({ route, navigation }: AppScreenProps<'EditVenueBooking'>) {
  const styles = useStyles();
  const { id, reference } = route.params;
  const [b, setB] = useState<VenueBookingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [eventName, setEventName] = useState('');
  const [date, setDate] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('120');
  const [slots, setSlots] = useState<VenueTimeSlot[] | null>(null);
  const [slot, setSlot] = useState<VenueTimeSlot | null>(null);
  // Why there are no times on the chosen date, in the server's words (closed that
  // day, inside the notice period, fully booked) rather than a guess made here.
  const [note, setNote] = useState<string | null>(null);
  const [origStartTime, setOrigStartTime] = useState('');
  const [scope, setScope] = useState<Scope>('this');

  const load = useCallback(async () => {
    try {
      setError(null);
      const d = await portal.venueBooking(id);
      setB(d);
      setEventName(d.eventName || '');
      setDate(dateOf(d.startAt));
      const dur = Math.max(60, Math.round((new Date(d.endAt).getTime() - new Date(d.startAt).getTime()) / 60000));
      setDurationMinutes(String(dur));
      setOrigStartTime(hhmm(d.startAt));
    } catch (e: any) { setError(e?.message || 'Could not load this booking.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Fetch available start-times whenever the date or duration changes.
  //
  // The booking being edited is excluded from the clash check (`excludeId`), the way
  // the server excludes it when saving. Without that, a booking blocked its own slot
  // AND every slot overlapping it: moving a 6pm booking to 5:30pm was refused by the
  // screen even though the API would have taken it, and re-saving without moving the
  // time meant picking a slot the screen had crossed out.
  useEffect(() => {
    if (!b?.venueId || !date) { setSlots(null); return; }
    let live = true;
    portal.venueTimes(b.venueId, date, Number(durationMinutes) || 120, id)
      .then((r) => {
        if (!live) return;
        const list = r.allSlots?.length ? r.allSlots : r.slots;
        setSlots(list); setNote(r.reason || null);
        const keep = list.find((s) => hhmm(s.startAt) === origStartTime && !s.taken) || null; setSlot(keep);
      })
      .catch((e: any) => { if (live) { setSlots([]); setSlot(null); setNote(e?.message || null); } });
    return () => { live = false; };
  }, [b?.venueId, date, durationMinutes, origStartTime, id]);

  const save = async () => {
    if (!slot) { setError('Choose a start time.'); return; }
    setError(null); setBusy(true);
    try {
      await portal.editVenueBooking(id, {
        eventName: eventName.trim() || undefined,
        startAt: slot.startAt, endAt: slot.endAt,
        durationMinutes: Number(durationMinutes) || undefined,
        applyTo: b?.seriesId ? scope : undefined,
      });
      navigation.goBack();
    } catch (e: any) { setError(e?.message || 'Could not save your changes.'); }
    finally { setBusy(false); }
  };

  if (!b) return <Screen title={`Edit ${reference || ''}`} scroll={false}><><Banner kind="error">{error}</Banner>{!error && <Loading label="Loading…" />}</></Screen>;

  const slotOptions = (slots || []).filter((s) => !s.taken || hhmm(s.startAt) === origStartTime).map((s) => ({ value: s.startAt, label: s.start }));
  const paid = b.finance?.invoice && Number(b.finance.invoice.paid) > 0;

  return (
    <Screen title={`Edit booking ${b.bookingNumber}`}>
      <Banner kind="error">{error}</Banner>
      <Text style={styles.venue}>{b.venue}</Text>
      {paid && <Banner kind="info">This booking has a payment. You can change the details and time, but changing the price isn’t possible here — please contact the council.</Banner>}
      {/* Said above, and until now with no way to act on it. */}
      {!!paid && <ContactCouncilButton />}

      {!!b.seriesId && (
        <View style={styles.scopeBox}>
          <FieldLabel>This booking repeats. Apply changes to</FieldLabel>
          {/* ---- Why these are Pressables with a radio role ------------------
              They were `<Text onPress=…>`. React Native Web wires onPress to
              onClick and does nothing else: it emits a tabIndex only for the
              roles button, checkbox, link, radio and switch, so with no role at
              all this reached the browser as a plain <div> that a mouse or a
              finger could operate and a keyboard could not (WCAG 2.1.1, Level
              A). A resident editing a repeating booking from the keyboard could
              not choose the scope, so their change silently went to the
              default, "This one", whatever they had meant by it. Which one was
              chosen was a background colour as well (WCAG 1.4.1), and React
              Native Web 0.19 maps no part of accessibilityState, so aria-checked
              is written out by hand for the web build. */}
          <View style={styles.scopeRow} accessibilityRole="radiogroup" accessibilityLabel="This booking repeats. Apply changes to">
            {([['this', 'This one'], ['following', 'This & later'], ['all', 'All']] as [Scope, string][]).map(([v, lbl]) => (
              <Pressable key={v} onPress={() => setScope(v)}
                accessibilityRole="radio"
                accessibilityLabel={lbl}
                accessibilityState={{ checked: scope === v }}
                aria-checked={scope === v}
                style={[styles.scopePillWrap, scope === v && styles.scopePillOn]}
              >
                <Text style={[styles.scopePillText, scope === v && styles.scopePillTextOn]}>{lbl}</Text>
              </Pressable>
            ))}
          </View>
          {scope !== 'this' && <Text style={styles.hint}>The new time-of-day applies to {scope === 'all' ? 'every occurrence' : 'this and later occurrences'}; each keeps its own date.</Text>}
        </View>
      )}

      <View style={styles.spacer2} />
      <FieldLabel>Event name</FieldLabel>
      <TextInput accessibilityLabel="Event name" value={eventName} onChangeText={setEventName} placeholder="What's the booking for?" placeholderTextColor={colors.textDim} style={styles.input} />

      <View style={styles.spacer3} />
      <FieldLabel required>Date</FieldLabel>
      <DateField label="Date" value={date} onChange={setDate} placeholder="Choose a date" />

      <View style={styles.spacer3} />
      <Select value={durationMinutes} options={DURATIONS} onChange={(v) => setDurationMinutes(v || '120')} title="Duration" />

      <View style={styles.spacer3} />
      <FieldLabel required>Start time</FieldLabel>
      {slots == null ? <Text style={styles.hint}>Loading available times…</Text>
        : slotOptions.length === 0 ? <Text style={styles.hint}>{note || 'No available start times for that date and duration — try another date.'}</Text>
          : <Select title="Start time" value={slot?.startAt || null} options={slotOptions} onChange={(v) => setSlot((slots || []).find((s) => s.startAt === v) || null)} placeholder="Choose a start time" />}

      <View style={styles.spacer5} />
      <View style={styles.boxRow}>
        <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.buttonFillRight} />
        <Button title="Save changes" onPress={save} busy={busy} style={styles.flex1_4} />
      </View>
      <View style={styles.spacer6} />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  venue: { color: colors.brand, fontSize: fs(16), fontWeight: '800', marginBottom: spacing(2) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text },
  hint: { color: colors.textDim, fontSize: fs(12.5), marginTop: spacing(1), lineHeight: 17 },
  scopeBox: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2), backgroundColor: colors.white },
  scopeRow: { flexDirection: 'row', marginTop: spacing(1) },
  // Split in two when the pill became a Pressable wrapping a Text: a border and
  // a background belong to the box, a colour and a weight to the words.
  scopePillWrap: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6, marginRight: 8, overflow: 'hidden', minHeight: 32, justifyContent: 'center' },
  scopePillText: { color: colors.brand, fontSize: fs(13), fontWeight: '600' },
  scopePillOn: { backgroundColor: colors.brand },
  scopePillTextOn: { color: colors.onBrand },
  /* moved from inline styles (Styling R3) */
  spacer2: { height: spacing(2) },
  spacer3: { height: spacing(3) },
  spacer5: { height: spacing(5) },
  boxRow: { flexDirection: 'row' },
  buttonFillRight: { flex: 1, marginRight: 10 },
  flex1_4: { flex: 1.4 },
  spacer6: { height: spacing(6) },
}));
