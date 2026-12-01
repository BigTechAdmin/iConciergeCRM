import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { Banner, Button, Lede, Loading } from '../components/ui';
import { FieldLabel, Select } from '../components/inputs';
import { Calendar } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { AppointmentHost, AppointmentSlot } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

const DURATIONS = [{ value: '15', label: '15 minutes' }, { value: '30', label: '30 minutes' }, { value: '45', label: '45 minutes' }, { value: '60', label: '1 hour' }];
const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ampm = (hm: string) => { const [h, m] = hm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
/** "Monday, Tuesday and Friday" — the host's working days, as a person reads them. */
const daysSentence = (days?: number[]) => {
  const names = (days || []).slice().sort((a, b) => a - b).map((d) => DAY_NAMES[d]).filter(Boolean);
  if (!names.length) return '';
  if (names.length === 1) return names[0] + 's';
  return names.slice(0, -1).map((n) => n + 's').join(', ') + ' and ' + names[names.length - 1] + 's';
};

/**
 * Request an appointment — the resident picks who they'd like to meet, what it's
 * about, and a day and time. It's lodged as "Pending confirmation" for the council
 * to confirm.
 *
 * The times come from the server (`appointmentHostTimes`), never from a list built
 * here. This screen used to offer every half hour from 9am to 4:30pm on any day of
 * the year for any host, so a resident could ask for a Sunday, for a time already
 * taken, or for tomorrow morning when the host needs a day's notice — and the
 * request was simply refused after they had filled the whole form in. The host's
 * days, hours, appointment length and notice period are council configuration, and
 * asking for them is the only way this screen can stay right when they change.
 */
export function RequestAppointmentScreen({ navigation }: AppScreenProps<'RequestAppointment'>) {
  const styles = useStyles();
  const [hosts, setHosts] = useState<AppointmentHost[] | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [notes, setNotes] = useState('');
  const now = new Date();
  const [month, setMonth] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [date, setDate] = useState<string | null>(null);
  const [duration, setDuration] = useState('30');
  const [slots, setSlots] = useState<AppointmentSlot[] | null>(null);
  const [slot, setSlot] = useState<AppointmentSlot | null>(null);
  const [noTimes, setNoTimes] = useState<string | null>(null);
  const [loadingTimes, setLoadingTimes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* Which box the message above is about, and a per-instance id to point at it
   * with. The wording lives in the one banner; the field says it is the one at
   * fault and where the reason is (WCAG 3.3.1, Level A). */
  const [errorField, setErrorField] = useState<'subject' | null>(null);
  const ERROR_ID = React.useId();

  useEffect(() => {
    portal.appointmentHosts().then((h) => { setHosts(h); if (h.length === 1) setHostId(h[0].id); })
      .catch((e) => { setError(e?.message || 'Could not load who you can meet with.'); setHosts([]); });
  }, []);

  const host = useMemo(() => (hosts || []).find((h) => h.id === hostId) || null, [hosts, hostId]);
  const hostOptions = useMemo(() => (hosts || []).map((h) => ({ value: h.id, label: h.title ? `${h.name} — ${h.title}` : h.name })), [hosts]);

  // Ask the server which times this host has free, whenever the host, the day or
  // the length changes. A stale answer is worse than none, so the previous choice
  // is cleared until the new answer arrives.
  const loadTimes = useCallback(async () => {
    if (!hostId || !date) { setSlots(null); setSlot(null); setNoTimes(null); return; }
    setLoadingTimes(true); setSlot(null);
    try {
      const r = await portal.appointmentHostTimes(hostId, date, Number(duration) || 30);
      setSlots(r.slots || []);
      setNoTimes((r.slots || []).some((s) => !s.taken) ? null : (r.reason || 'No times are available that day.'));
    } catch (e: any) {
      setSlots([]); setNoTimes(e?.message || 'Could not load the available times.');
    } finally { setLoadingTimes(false); }
  }, [hostId, date, duration]);
  useEffect(() => { loadTimes(); }, [loadTimes]);

  const submit = async () => {
    setError(null);
    setErrorField(null);
    if (!hostId) return setError('Choose who you would like to meet with.');
    if (!subject.trim()) { setErrorField('subject'); return setError('Tell us what the appointment is about.'); }
    if (!date) return setError('Choose a preferred day.');
    if (!slot) return setError('Choose one of the available times.');
    setBusy(true);
    try {
      await portal.requestAppointment({ hostId, subject: subject.trim(), startAt: slot.startAt, durationMinutes: Number(duration), notes: notes.trim() || undefined });
      navigation.goBack();
    } catch (e: any) {
      // Somebody else may have taken the slot between it being offered and this
      // request, so the freshest answer is fetched again rather than leaving the
      // resident staring at a time that is no longer there.
      setError(e?.message || 'Could not request the appointment. Please choose another time.');
      loadTimes();
      setBusy(false);
    }
  };

  if (hosts === null) return <Screen title="Request an appointment" scroll={false}><Loading label="Loading…" /></Screen>;

  return (
    <Screen footerNote={<Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>} title="Request an appointment"
      footer={
        <View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          <Button title={busy ? 'Requesting…' : 'Request appointment'} busy={busy} onPress={submit} style={styles.flex1_4} />
        </View>
      }>
      <Lede>Choose who you'd like to meet, what it's about, and a day and time that suits. Only the times they're free are shown; the council confirms it with you.</Lede>

      <FieldLabel required>Who would you like to meet?</FieldLabel>
      <Select title="Host" value={hostId} options={hostOptions} onChange={(v) => { setHostId(v); setSlot(null); }} placeholder="Choose who to meet with" />
      {!!host && !!(host.availableDays || []).length && (
        <Text style={styles.avail}>
          {host.name} sees people on {daysSentence(host.availableDays)}, {ampm(host.availableFrom || '09:00')}–{ampm(host.availableTo || '17:00')}
          {host.minNoticeHours ? `, with at least ${host.minNoticeHours} hours’ notice` : ''}.
        </Text>
      )}

      <View style={styles.spacer4} />
      <FieldLabel required>What is it about?</FieldLabel>
      {/* A FieldLabel is a <Text>, so nothing associates it with the box and
          both fields on this screen announced as "edit, blank" (WCAG 4.1.2). */}
      <TextInput accessibilityLabel="What is it about?, required" aria-required
        aria-invalid={errorField === 'subject' ? true : undefined}
        aria-describedby={errorField === 'subject' ? ERROR_ID : undefined}
        value={subject} onChangeText={setSubject} placeholder="e.g. Discuss a development application" placeholderTextColor={colors.textDim} style={[styles.input, errorField === 'subject' && styles.invalid]} />

      <View style={styles.spacer3} />
      <FieldLabel>Length</FieldLabel>
      <Select title="Length" value={duration} options={DURATIONS} onChange={(v) => setDuration(v || '30')} />

      <View style={styles.spacer4} />
      <FieldLabel required>Preferred day</FieldLabel>
      <Calendar month={month} onMonthChange={setMonth} selected={date} onSelect={setDate} />

      <View style={styles.spacer4} />
      <FieldLabel required>Available times</FieldLabel>
      {!hostId ? <Text style={styles.hint}>Choose who you'd like to meet first.</Text>
        : !date ? <Text style={styles.hint}>Pick a day above to see when they're free.</Text>
          : loadingTimes ? <Text style={styles.hint}>Checking when they're free…</Text>
            : (
              <>
                {/* One time is chosen out of the row, and the chosen one was
                    drawn in the brand colour and nothing else: colour alone
                    (WCAG 1.4.1), absent from the tree (WCAG 4.1.2). */}
                <View style={styles.slotWrap} accessibilityRole="radiogroup" accessibilityLabel="Preferred time">
                  {(slots || []).map((s) => {
                    const on = slot?.startAt === s.startAt;
                    if (s.taken) return <View key={s.startAt} style={[styles.slot, styles.slotTaken]}><Text style={styles.slotTakenText}>{ampm(s.start)}</Text></View>;
                    return (
                      <Pressable accessibilityRole="radio" accessibilityLabel={ampm(s.start)} accessibilityState={{ checked: on }} aria-checked={on} key={s.startAt} onPress={() => setSlot(s)} style={[styles.slot, on && styles.slotOn]}>
                        <Text style={[styles.slotText, on && styles.onBrand]}>{ampm(s.start)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {!!noTimes && <Text style={styles.hint}>{noTimes}</Text>}
                {!noTimes && (slots || []).some((s) => s.taken) && <Text style={styles.hint}>Greyed times are already taken.</Text>}
              </>
            )}

      <View style={styles.spacer4} />
      <FieldLabel>Anything else? (optional)</FieldLabel>
      <TextInput accessibilityLabel="Anything else? (optional)" value={notes} onChangeText={setNotes} placeholder="Add any details that will help" placeholderTextColor={colors.textDim} multiline style={styles.textarea} />
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  avail: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 6 },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: 4 },
  slotWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  slotOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  slotText: { color: colors.text, fontWeight: '600', fontSize: fs(13.5) },
  slotTaken: { backgroundColor: colors.calendarOffBg, borderColor: colors.calendarOffLine },
  slotTakenText: { color: colors.calendarOffText, fontWeight: '600', fontSize: fs(13.5), textDecorationLine: 'line-through' },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 90, textAlignVertical: 'top' },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  spacer4: { height: spacing(4) },
  invalid: { borderColor: colors.danger },
  spacer3: { height: spacing(3) },
  onBrand: { color: colors.onBrand },
}));
