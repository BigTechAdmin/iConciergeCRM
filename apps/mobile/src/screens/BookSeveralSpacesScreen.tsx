import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, spacing, type, makeStyles } from '../theme';
import { Banner, Button, Card, Field, Lede, Loading, SectionTitle } from '../components/ui';
import { DateField } from '../components/Calendar';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * SEVERAL SPACES IN ONE BOOKING (M18 BR-21)
 *
 * The hall and the foyer together, at times of their own, under one reference,
 * on one invoice, paid once. Every space is checked as an ordinary booking is,
 * and all of them are booked or none. Where none of the venues needs the
 * council to approve, it is confirmed straight away and can be paid now;
 * otherwise it waits as a request and nothing is owed until it is approved.
 * ========================================================================== */
type Space = { venueId: string | null; date: string; start: string; finish: string };
const blank = (): Space => ({ venueId: null, date: '', start: '', finish: '' });
const D = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toIso = (d: string, t: string) => new Date(`${d}T${t}:00`).toISOString();
const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;
const when = (v?: string | null) => v ? new Date(v).toLocaleString('en-AU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

export function BookSeveralSpacesScreen({ navigation }: AppScreenProps<'BookSeveralSpaces'>) {
  const styles = useStyles();
  const [venues, setVenues] = useState<Array<{ id: string; name: string }> | null>(null);
  const [cats, setCats] = useState<Array<{ id: string; name: string }>>([]);
  const [feeCategoryId, setFeeCategoryId] = useState<string | null>(null);
  const [eventName, setEventName] = useState('');
  const [attendees, setAttendees] = useState('');
  const [spaces, setSpaces] = useState<Space[]>([blank(), blank()]);
  const [terms, setTerms] = useState<Record<string, { id: string; title: string; version: number } | null>>({});
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any | null>(null);

  useEffect(() => {
    portal.venues().then((v: any[]) => setVenues(v.map((x) => ({ id: x.id, name: x.name })))).catch((e: any) => { setError(e?.message || 'Could not load the venues.'); setVenues([]); });
    portal.venueFeeCategories().then((c: any[]) => setCats(c.map((x) => ({ id: x.id, name: x.name })))).catch(() => setCats([]));
  }, []);
  const chosen = Array.from(new Set(spaces.map((s) => s.venueId).filter(Boolean))) as string[];
  useEffect(() => {
    for (const vid of chosen) {
      if (vid in terms) continue;
      portal.venueBookingTerms(vid, feeCategoryId).then((r) => setTerms((t) => ({ ...t, [vid]: r.terms ? { id: r.terms.id, title: r.terms.title, version: r.terms.version } : null })))
        .catch(() => setTerms((t) => ({ ...t, [vid]: null })));
    }
  }, [chosen.join('|'), feeCategoryId]);

  const setSpace = (i: number, patch: Partial<Space>) => setSpaces((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const venueName = (id: string) => venues?.find((v) => v.id === id)?.name || 'Venue';

  async function submit() {
    setError(null);
    for (const [i, s] of spaces.entries()) {
      if (!s.venueId) { setError(`Choose the venue for space ${i + 1}.`); return; }
      if (!D.test(s.date)) { setError(`Choose the date for space ${i + 1}.`); return; }
      if (!HM.test(s.start) || !HM.test(s.finish)) { setError(`Give the start and finish for space ${i + 1}, as HH:MM.`); return; }
      if (s.finish <= s.start) { setError(`Space ${i + 1} has to finish after it starts.`); return; }
    }
    const needTerms = chosen.filter((vid) => terms[vid] && !accepted[vid]);
    if (needTerms.length) { setError(`Read and accept the hire terms for ${needTerms.map(venueName).join(' and ')}.`); return; }
    setBusy(true);
    try {
      const acceptedTerms: Record<string, string> = {};
      for (const vid of chosen) if (terms[vid]) acceptedTerms[vid] = terms[vid]!.id;
      const r = await portal.createVenueCart({
        feeCategoryId, eventName: eventName.trim() || null, attendees: attendees ? Number(attendees) : undefined, acceptedTerms,
        items: spaces.map((s) => ({ venueId: s.venueId!, startAt: toIso(s.date, s.start), endAt: toIso(s.date, s.finish), rateBasis: 'hourly' })),
      });
      setDone(r);
    } catch (e: any) { setError(e?.message || 'The spaces could not be booked.'); }
    finally { setBusy(false); }
  }

  if (done) {
    return (
      <Screen title="Booking made">
        <Banner kind="success">{done.waitingForApproval
          ? `Booking ${done.cartNumber} is with the council to approve. Nothing is owed until it is approved.`
          : `Booking ${done.cartNumber} is confirmed: ${done.spaces.length} spaces on one invoice of ${money(done.total)}.`}</Banner>
        <Card>
          {done.spaces.map((s: any) => (
            <View key={s.id} style={styles.row}>
              <Text style={styles.strong}>{s.venue}</Text>
              <Text style={styles.muted}>{when(s.startAt)} to {when(s.endAt)}</Text>
            </View>
          ))}
        </Card>
        {!!done.payBookingId && <Button title={`Pay ${money(done.balance)} now`} onPress={() => navigation.navigate('VenueFees', { id: done.payBookingId, reference: done.cartNumber })} />}
        <Button title="My venue bookings" variant="ghost" onPress={() => navigation.navigate('VenueBookings')} />
      </Screen>
    );
  }

  return (
    <Screen title="Book Several Spaces">
      <Lede>Book more than one space for the same event, such as a hall and its foyer, each at its own times. They are booked together or not at all, on one invoice, paid once.</Lede>
      <Banner kind="error">{error}</Banner>
      {venues === null ? <Loading label="Loading the venues…" /> : (
        <>
          <Field label="What the event is" value={eventName} onChangeText={setEventName} />
          <Field label="How many people" value={attendees} onChangeText={setAttendees} keyboardType="number-pad" />
          {cats.length > 0 && <Select label="Hirer type" value={feeCategoryId} options={cats.map((c) => ({ value: c.id, label: c.name }))} onChange={setFeeCategoryId} />}
          {spaces.map((s, i) => (
            <Card key={i} style={styles.space}>
              <SectionTitle>{`Space ${i + 1}`}</SectionTitle>
              <Select label={`Venue for space ${i + 1}`} value={s.venueId} options={(venues || []).map((v) => ({ value: v.id, label: v.name }))} onChange={(v) => setSpace(i, { venueId: v })} />
              <FieldLabel>{`Date for space ${i + 1}`}</FieldLabel>
              <DateField label={`Date for space ${i + 1}`} value={s.date || null} onChange={(v) => setSpace(i, { date: v })} placeholder="DD/MM/YYYY" />
              <View style={styles.spacer3} />
              <View style={styles.pair}>
                <View style={styles.fill}><Field label="Start (HH:MM)" value={s.start} onChangeText={(v) => setSpace(i, { start: v })} autoCapitalize="none" /></View>
                <View style={styles.fill}><Field label="Finish (HH:MM)" value={s.finish} onChangeText={(v) => setSpace(i, { finish: v })} autoCapitalize="none" /></View>
              </View>
              {spaces.length > 2 && <Button title="Remove this space" variant="ghost" accessibilityLabel={`Remove space ${i + 1}`} onPress={() => setSpaces((all) => all.filter((_, j) => j !== i))} />}
            </Card>
          ))}
          {spaces.length < 10 && <Button title="Add another space" variant="ghost" onPress={() => setSpaces((all) => [...all, blank()])} />}
          {chosen.filter((vid) => terms[vid]).map((vid) => (
            <CheckRow key={vid} label={`I have read and accept ${terms[vid]!.title} (version ${terms[vid]!.version}) for ${venueName(vid)}`} value={!!accepted[vid]} onChange={(v) => setAccepted((a) => ({ ...a, [vid]: v }))} />
          ))}
          <Button title="Book these spaces together" busy={busy} onPress={submit} />
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  space: { marginTop: spacing(3) },
  pair: { flexDirection: 'row', gap: spacing(2) },
  row: { paddingVertical: spacing(2), borderBottomWidth: 1, borderBottomColor: colors.line },
  strong: { ...type.body, fontWeight: '700', color: colors.text },
  muted: { ...type.small, color: colors.textDim },
  /* moved from inline styles (Styling R3) */
  spacer3: { height: spacing(3) },
  fill: { flex: 1 },
}));
