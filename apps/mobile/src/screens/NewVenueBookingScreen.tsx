import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, makeStyles, fs } from '../theme';
import { Banner, Button, Field, Loading } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField, ymd } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { FeeCategory, Venue, VenueCosts, VenueLookups, VenueOpenings, VenueTimeSlot } from '../api/types';
import { money } from '../util/venue';
import { pickDocument, PickedImage } from '../util/image';
import { clearDraft, loadDraft, saveDraft } from '../util/draft';
import type { AppScreenProps } from '../navigation/types';

// Event Duration options (30-min increments), matching iConcierge's dropdown. The
// venue's minimum hire is a server rule (`openings.minHours`), so the list is
// trimmed to it rather than offering half an hour at a hall with a two-hour minimum.
const ALL_DURATIONS: { value: string; label: string }[] = (() => {
  const out: { value: string; label: string }[] = [];
  for (let m = 30; m <= 8 * 60; m += 30) { const h = m / 60; out.push({ value: String(m), label: h === 1 ? '1 hour' : `${h} hours` }); }
  return out;
})();
const PATTERNS = [{ value: 'none', label: 'Does not repeat' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }];
const DOW = [['0', 'S'], ['1', 'M'], ['2', 'T'], ['3', 'W'], ['4', 'T'], ['5', 'F'], ['6', 'S']] as const;
// The single letters above are what fits in a 34px circle. They are not names:
// two of the seven are "T" and two are "S", so a screen reader reading the
// letters offers the same word twice and a voice-control user has nothing
// unambiguous to say. The day chips are named from this list instead.
const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Step = 'when' | 'time' | 'extras' | 'pay';
const STEP_TITLES: Record<Step, string> = { when: 'Date & Duration', time: 'Booking Time', extras: 'Additional Details', pay: 'Payment' };
const STEP_ORDER: Step[] = ['when', 'time', 'extras', 'pay'];

export function NewVenueBookingScreen({ route, navigation }: AppScreenProps<'NewVenueBooking'>) {
  const styles = useStyles();
  const { venueId, venueName } = route.params;
  const draftName = `venue_${venueId}`;
  const [venue, setVenue] = useState<Venue | null>(null);
  const [lookups, setLookups] = useState<VenueLookups>({ eventTypes: [], facilityTypes: [] });
  const [feeCats, setFeeCats] = useState<FeeCategory[]>([]);
  const [step, setStep] = useState<Step>('when');
  const [error, setError] = useState<string | null>(null);
  /* The booking question a press on Continue found empty, outlined in red. */
  const [missingKey, setMissingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const restored = useRef(false);
  /** What was brought back from the device, shown with the way to refuse it. */
  const [restoredNote, setRestoredNote] = useState<string | null>(null);

  // Step 1 — Date & Duration
  const [feeCategoryId, setFeeCategoryId] = useState<string | null>(null);
  /* Build 43: a library venue asks for a library member number, checked with the
     library system, for the member rate; anyone else books as a guest. */
  const [memberNumber, setMemberNumber] = useState('');
  const [libraryCheck, setLibraryCheck] = useState<{ valid: boolean; message: string } | null>(null);
  const [asGuest, setAsGuest] = useState(false);
  // The hire terms (accepted before booking) and any equipment added to the hire.
  const [terms, setTerms] = useState<{ id: string; title: string; body: string; version: number } | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [extras, setExtras] = useState<Array<{ id: string; name: string; unitPrice: number; priceBasis: string; quantity: number }>>([]);
  const [wanted, setWanted] = useState<Record<string, number>>({});
  const chosen = () => Object.entries(wanted).filter(([, q]) => q > 0).map(([resourceId, quantity]) => ({ resourceId, quantity }));
  const [eventDescription, setEventDescription] = useState('');
  const [eventType, setEventType] = useState<string | null>(route.params.eventType || null);
  const [attendees, setAttendees] = useState(route.params.attendees != null ? String(route.params.attendees) : '');
  const [date, setDate] = useState(route.params.date || '');
  const [durationMinutes, setDurationMinutes] = useState('120');
  const [setupTime, setSetupTime] = useState<boolean | null>(null);
  const [intake, setIntake] = useState<Record<string, string>>({});
  const [pattern, setPattern] = useState('none');
  const [interval, setInterval] = useState('1');
  const [days, setDays] = useState<number[]>([]);
  const [endMode, setEndMode] = useState<'count' | 'until'>('count');
  const [count, setCount] = useState('4');
  const [until, setUntil] = useState('');

  // Step 2 — Booking Time
  const [slots, setSlots] = useState<VenueTimeSlot[] | null>(null);
  const [slot, setSlot] = useState<VenueTimeSlot | null>(null);
  const [slotNote, setSlotNote] = useState<string | null>(null);

  // Which dates this venue can actually be booked on — its opening days, its notice
  // period and the dates already gone. Asked of the server rather than worked out
  // here: these are council settings that change, and a copy of them in the app is
  // a copy that goes stale. Without it the wizard offered any date at all and the
  // booking was refused at the last step.
  const [openings, setOpenings] = useState<VenueOpenings | null>(null);

  // Step 3 — Additional Details
  const [specialEvent, setSpecialEvent] = useState<boolean | null>(null);
  const [applicationFeePaid, setApplicationFeePaid] = useState<boolean | null>(null);
  const [insuranceMeets, setInsuranceMeets] = useState<boolean | null>(null);
  const [insuranceDoc, setInsuranceDoc] = useState<PickedImage | null>(null);

  // Live running price (improvement) + final costs
  const [preview, setPreview] = useState<VenueCosts | null>(null);
  const [costs, setCosts] = useState<VenueCosts | null>(null);
  // What actually got booked, when some dates of a series could not be taken.
  const [outcome, setOutcome] = useState<{ id: string; reference: string; booked: number; skipped: Array<{ startAt: string; reason: string }> } | null>(null);

  const load = useCallback(async () => {
    try {
      const today = ymd(new Date());
      const horizon = ymd(new Date(Date.now() + 180 * 86400000));
      const [v, lk, fc, op] = await Promise.all([
        portal.venue(venueId),
        portal.venueLookups().catch(() => ({ eventTypes: [], facilityTypes: [] })),
        portal.venueFeeCategories().catch(() => [] as FeeCategory[]),
        portal.venueOpenings(venueId, today, horizon).catch(() => null),
      ]);
      setVenue(v); setLookups(lk); setFeeCats(fc); setOpenings(op);
      // Restore an in-progress draft for this venue (once).
      const d = await loadDraft<any>(draftName);
      if (d && !restored.current) {
        restored.current = true;
        if (d.feeCategoryId != null) setFeeCategoryId(d.feeCategoryId);
        else if (fc.length) setFeeCategoryId(fc[0].id);
        if (d.eventDescription) setEventDescription(d.eventDescription);
        if (d.eventType) setEventType(d.eventType);
        if (d.attendees) setAttendees(d.attendees);
        if (d.date) setDate(d.date);
        if (d.durationMinutes) setDurationMinutes(d.durationMinutes);
        if (d.setupTime != null) setSetupTime(d.setupTime);
        if (d.intake) setIntake(d.intake);
        /* SAY SO. This wizard has kept an interrupted booking on the device for
           some time and restored it in SILENCE: a resident coming back the
           following week met their own half-finished form with nothing to tell
           it from a bug, and an event description and a date they had to clear
           one box at a time to book something else. The notice goes in this
           screen's own live-region Banner, with "Start again" beside it — the
           same shape the two lodgement wizards now use, because an interrupted
           form should end the same way wherever a resident meets one. */
        if (d.eventDescription || d.date) {
          setRestoredNote(
            'We kept the booking you had started on this device, so you can carry on where you left off. '
            + 'Nothing has been sent to the council.',
          );
        }
      } else if (fc.length) {
        setFeeCategoryId((cur) => cur ?? fc[0].id);
      }
    } catch (e: any) { setError(e?.message || 'Could not load the venue.'); }
  }, [venueId, draftName]);
  useEffect(() => { load(); }, [load]);

  const repeats = pattern !== 'none';
  /* The venue's own minimum and interval (crm-2026-11-05d), straight from the
     server: a 60-minute minimum in 15-minute steps offers 1 hour, 1 hour 15
     minutes, 1 hour 30 minutes and so on. */
  const stepMinutes = Math.max(5, Number((openings as any)?.durationStepMinutes) || 30);
  const minMinutes = Math.max(stepMinutes, Math.round((openings?.minHours || 0) * 60) || stepMinutes);
  const durations = durationOptions(minMinutes, stepMinutes);
  const dur = Math.max(minMinutes, Number(durationMinutes) || 60);
  const capacity = venue?.capacity != null && Number(venue.capacity) > 0 ? Number(venue.capacity) : null;
  const overCapacity = capacity != null && Number(attendees) > capacity;
  const openDay = openings?.days.find((d) => d.date === date) || null;
  const nextOpen = (openings?.days || []).filter((d) => d.bookable).slice(0, 6);
  const toggleDay = (d: number) => setDays((ds) => ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d].sort((a, b) => a - b));
  const setIntakeVal = (k: string, val: string) => setIntake((s) => ({ ...s, [k]: val }));

  // Auto-save the draft whenever the key inputs change (improvement).
  useEffect(() => {
    if (!venue) return;
    saveDraft(draftName, { feeCategoryId, eventDescription, eventType, attendees, date, durationMinutes, setupTime, intake });
  }, [venue, draftName, feeCategoryId, eventDescription, eventType, attendees, date, durationMinutes, setupTime, intake]);

  // Live running price on the Date/Duration + Time steps. Before a start time is
  // chosen there is nothing to price but a midday slot of the chosen length; once
  // one IS chosen the estimate is re-priced for that exact slot, because hire rates
  // are banded (business hours vs after hours) and an evening booking costs more
  // than the midday guess. Showing the guess beside a chosen evening slot quoted a
  // price the invoice then disagreed with.
  const previewFor = useCallback(async () => {
    if (!date) { setPreview(null); return; }
    const startAt = slot ? slot.startAt : new Date(`${date}T12:00:00`).toISOString();
    const endAt = slot ? slot.endAt : new Date(new Date(startAt).getTime() + dur * 60000).toISOString();
    try {
      const c = await portal.venueCosts({ venueId, rateBasis: 'hourly', startAt, endAt, feeCategoryId: feeCategoryId || undefined, applicationFeePaid: applicationFeePaid === true, insuranceMeets: insuranceMeets === true, recurrence: buildRecurrence() || undefined } as any);
      setPreview(c);
    } catch { setPreview(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId, date, dur, slot, feeCategoryId, applicationFeePaid, insuranceMeets, pattern, interval, days.join(','), endMode, count, until]);
  useEffect(() => { if (step === 'when' || step === 'time' || step === 'extras') previewFor(); }, [step, previewFor]);

  const buildRecurrence = () => {
    if (pattern === 'none') return null;
    const r: any = { frequency: pattern, interval: Math.max(1, Number(interval) || 1) };
    if (pattern === 'weekly') r.daysOfWeek = days.length ? days : (slot ? [new Date(slot.startAt).getDay()] : []);
    if (endMode === 'until' && until.trim()) r.until = until.trim(); else r.count = Math.max(1, Math.min(Number(count) || 1, 60));
    return r;
  };

  // A venue with a two-hour minimum must not sit on a 30-minute default, or the
  // first thing the resident sees is a price for a duration they can't book.
  useEffect(() => {
    if (Number(durationMinutes) < minMinutes) setDurationMinutes(String(minMinutes));
    else if (Number(durationMinutes) % stepMinutes !== 0) setDurationMinutes(String(Math.ceil(Number(durationMinutes) / stepMinutes) * stepMinutes));
  }, [minMinutes, stepMinutes, durationMinutes]);

  // ---- step transitions -----------------------------------------------------
  const goTime = async () => {
    if (!eventDescription.trim()) { setError('Please describe your event.'); return; }
    if (!date) { setError('Choose an event date.'); return; }
    // Build 39: the number of attendees is required, so it can be checked against the venue's capacity.
    if (!(Number(attendees) > 0)) { setError('Please enter the number of attendees.'); return; }
    // More people than the venue holds, and a booking that does not yet include
    // its set-up time, both stop here (Gloria's 5 November evening list).
    if (overCapacity) { setError(`${venue?.name || 'This venue'} holds up to ${capacity} people. Please lower the number of attendees or choose a larger venue.`); return; }
    if (setupTime !== true) {
      setError(setupTime === false
        ? 'Please make the event duration long enough to include your set-up and pack-down time, then answer Yes.'
        : 'Please answer whether your booking duration includes set-up and pack-down time.');
      return;
    }
    // The server has already said whether this date can be booked, and why not.
    // Stopping here (with its words) is the difference between a resident changing
    // one field and a resident being refused after filling in four screens.
    if (openDay && !openDay.bookable) { setError(openDay.reason || 'That date can’t be booked at this venue.'); return; }
    for (const f of venue?.fields || []) if (f.isRequired && !String(intake[f.fieldKey] || '').trim()) { setMissingKey(f.fieldKey); setError(`“${f.label}” is required.`); return; }
    setMissingKey(null);
    setError(null); setSlots(null); setSlot(null); setSlotNote(null); setStep('time');
    try {
      // With a repeat chosen, only the times free on every date are offered.
      const r = await portal.venueTimes(venueId, date, dur, undefined, buildRecurrence());
      setSlots(r.allSlots?.length ? r.allSlots : r.slots);
      setSlotNote(r.reason || null);
    } catch (e: any) { setError(e?.message || 'Could not load available times.'); setSlots([]); }
  };

  const goExtras = () => { if (!slot) { setError('Choose a start time.'); return; } setError(null); setStep('extras'); };

  const goPay = async () => {
    if (venue?.minPublicLiability != null && insuranceMeets == null) { setError('Please confirm whether your public-liability cover meets the minimum.'); return; }
    if (!slot) { setError('Choose a start time.'); return; }
    setError(null); setCosts(null); setStep('pay');
    try {
      const t = await portal.venueBookingTerms(venueId, feeCategoryId).catch(() => ({ terms: null, resources: [] as any[] }));
      if (t.terms?.id !== terms?.id) setTermsAccepted(false);
      setTerms(t.terms); setExtras(t.resources || []);
      const c = await portal.venueCosts({ venueId, rateBasis: 'hourly', startAt: slot.startAt, endAt: slot.endAt, feeCategoryId: feeCategoryId || undefined, applicationFeePaid: applicationFeePaid === true, insuranceMeets: insuranceMeets === true, resources: chosen(), recurrence: buildRecurrence() || undefined } as any);
      setCosts(c);
    } catch (e: any) { setError(e?.message || 'Could not calculate the cost.'); }
  };
  const reprice = async (next: Record<string, number>) => {
    setWanted(next);
    if (!slot) return;
    try {
      const resources = Object.entries(next).filter(([, q]) => q > 0).map(([resourceId, quantity]) => ({ resourceId, quantity }));
      setCosts(await portal.venueCosts({ venueId, rateBasis: 'hourly', startAt: slot.startAt, endAt: slot.endAt, feeCategoryId: feeCategoryId || undefined, applicationFeePaid: applicationFeePaid === true, insuranceMeets: insuranceMeets === true, resources, recurrence: buildRecurrence() || undefined } as any));
    } catch (e: any) { setError(e?.message || 'Could not calculate the cost.'); }
  };

  const back = () => { const i = STEP_ORDER.indexOf(step); if (i <= 0) { navigation.goBack(); return; } setError(null); setStep(STEP_ORDER[i - 1]); };

  /**
   * Empty the form and forget the copy on the device.
   *
   * The fee category goes back to the venue's first one rather than to nothing,
   * because that is what a fresh arrival gets (see `load`) and "start again"
   * has to mean the form as it would have been, not a form with a hole in it.
   */
  const startAgain = () => {
    setRestoredNote(null);
    clearDraft(draftName);
    setEventDescription(''); setEventType(null); setAttendees(''); setDate('');
    setDurationMinutes('120'); setSetupTime(null); setIntake({});
    setSlots(null); setSlot(null); setSlotNote(null); setPreview(null);
    setSpecialEvent(null); setApplicationFeePaid(null); setInsuranceMeets(null); setInsuranceDoc(null);
    setFeeCategoryId(feeCats.length ? feeCats[0].id : null);
    setError(null); setStep('when');
  };

  const attachInsurance = async () => {
    try { const doc = await pickDocument(); if (doc) setInsuranceDoc(doc); }
    catch (e: any) { setError(e?.message || 'Could not attach that file.'); }
  };

  const submit = async (paymentOption: 'now' | 'within_2h', tentative = false) => {
    if (!slot) { setError('Choose a start time.'); return; }
    if (terms && !termsAccepted) { setError(`Please read and accept the hire terms (${terms.title}) to book.`); return; }
    const recurrence = buildRecurrence();
    setError(null); setBusy(true);
    try {
      const res = await portal.createVenueBooking({
        tentative: tentative || undefined,
        venueId, startAt: slot.startAt, endAt: slot.endAt, rateBasis: 'hourly',
        eventName: eventDescription.trim(), eventDescription: eventDescription.trim(),
        eventType: eventType || undefined, attendees: attendees ? Number(attendees) : null,
        feeCategoryId: feeCategoryId || undefined, intakeData: Object.keys(intake).length ? intake : undefined,
        durationMinutes: dur, setupTimeAllowed: setupTime ?? undefined, specialEvent: specialEvent ?? undefined,
        applicationFeePaid: applicationFeePaid ?? undefined, insuranceMeets: insuranceMeets ?? undefined,
        insuranceDoc: insuranceDoc ? { filename: insuranceDoc.filename, contentType: insuranceDoc.contentType, dataBase64: insuranceDoc.dataBase64 } : null,
        paymentOption, recurrence,
        acceptedTermsId: terms && termsAccepted ? terms.id : undefined, resources: chosen().length ? chosen() : undefined,
        libraryMemberNumber: (venue as any)?.libraryRates && memberNumber.trim() ? memberNumber.trim() : undefined, libraryGuest: (venue as any)?.libraryRates ? asGuest || !memberNumber.trim() : undefined,
      } as any);
      await clearDraft(draftName);
      const first = res.booked?.[0];
      if (!first) { setError('The booking could not be created — please try another time.'); return; }
      // Dates in a series the venue could not take are reported back. Walking
      // straight past them left the resident believing they had booked six weeks
      // when they had booked four — they would only find out by counting the list.
      if ((res.skipped || []).length) { setOutcome({ id: first.id, reference: first.bookingNumber, booked: res.booked.length, skipped: res.skipped }); return; }
      // Always land on the booking's payment screen — the same behaviour whichever
      // way the resident reached here (browse or search) and whether or not it's a
      // recurring series. For a series we open the first occurrence to pay; the rest
      // are listed under My Venue Bookings.
      navigation.replace('VenueBookingDetail', { id: first.id, reference: first.bookingNumber });
    } catch (e: any) { setError(e?.message || 'Could not create the booking.'); }
    finally { setBusy(false); }
  };

  // The venue never arrived, so there is no form to draw. This used to return
  // the spinner unconditionally — and it sat ABOVE every path that renders the
  // error banner, so a failed load left the resident watching it turn forever
  // with nothing to read and no way to know the request had already failed.
  // `!venue && !error` is the guard ServiceRequestDetailScreen uses: spin only
  // while there is still something to wait for, and otherwise say what went
  // wrong and offer both ways out of the screen.
  if (!venue) {
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>}
        title={venueName || 'Book venue'}
        scroll={!!error}
        footer={error ? (
          <View style={styles.rowGap}>
            <Button title="Go back" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
            <Button title="Try again" onPress={() => { setError(null); load(); }} style={styles.flex1_3} />
          </View>
        ) : undefined}
      >
        {!venue && !error ? <Loading label="Loading…" /> : null}
      </Screen>
    );
  }

  // A repeating booking where the venue could not take every date. The dates that
  // did not happen are named, with the venue's reason, before the resident moves on.
  if (outcome) {
    return (
      <Screen title={`Book — ${venue.name}`} footer={<Button title="View my booking" onPress={() => navigation.replace('VenueBookingDetail', { id: outcome.id, reference: outcome.reference })} />}>
        <Banner kind="success">{outcome.booked} of {outcome.booked + outcome.skipped.length} dates were booked ({outcome.reference}).</Banner>
        <Text style={styles.prompt}>These dates could not be booked:</Text>
        {outcome.skipped.map((s, i) => (
          <View key={i} style={styles.skipRow}>
            <Text style={styles.skipDate}>{new Date(s.startAt).toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</Text>
            <Text style={styles.skipWhy}>{s.reason}</Text>
          </View>
        ))}
      </Screen>
    );
  }

  const stepNo = STEP_ORDER.indexOf(step) + 1;
  const header = <View style={styles.progress}>{STEP_ORDER.map((s, i) => <View key={s} style={[styles.pip, i < stepNo ? styles.pipOn : null]} />)}</View>;
  const crumb = <Text style={styles.crumb}>Step {stepNo} of 4 · {STEP_TITLES[step]}</Text>;

  // ---- Step 1: Date & Duration ----------------------------------------------
  if (step === 'when') {
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>} title={`Book — ${venue.name}`} footer={<Button title="Next: choose a time" onPress={goTime} />}>
        {header}{crumb}
        {/* Unconditional, like every Banner in this app: a region created at the
            same moment as its message is a region nothing was watching. */}
        <Banner kind="info">{restoredNote}</Banner>
        {!!restoredNote && (
          <View style={styles.rowGapBottom}>
            <Button title="Start again" variant="ghost" onPress={startAgain} style={styles.fill} />
            <Button title="Keep it" variant="ghost" onPress={() => setRestoredNote(null)} style={styles.fill} />
          </View>
        )}
        <Text style={styles.forWho}>Booking for {venue.name}</Text>

        {(venue as any).libraryRates && (
          <>
            <FieldLabel>Library member number</FieldLabel>
            <Field value={memberNumber} onChangeText={(v) => { setMemberNumber(v); setLibraryCheck(null); }} autoCapitalize="none" placeholder="On your library card, for the member rate" />
            <Button title="Check my membership" variant="ghost" onPress={async () => { setLibraryCheck(null); try { const r = await portal.libraryCheck(memberNumber); setLibraryCheck({ valid: r.valid, message: r.message }); if (!r.valid) setAsGuest(true); } catch (e: any) { setLibraryCheck({ valid: false, message: e?.message || 'The membership could not be checked.' }); } }} />
            <Banner kind={libraryCheck?.valid ? 'success' : 'info'}>{libraryCheck?.message || ''}</Banner>
            <CheckRow label="Book as a guest (the guest rate)" value={asGuest} onChange={setAsGuest} />
            <View style={styles.spacer2} />
          </>
        )}
        {feeCats.length > 0 && !(venue as any).libraryRates && (
          <>
            <FieldLabel>Fee category</FieldLabel>
            <Select title="Fee category" value={feeCategoryId} options={feeCats.map((f) => ({ value: f.id, label: f.name }))} onChange={setFeeCategoryId} placeholder="Choose a fee category" />
            <View style={styles.spacer2} />
          </>
        )}

        <FieldLabel required>Event description</FieldLabel>
        {/* A FieldLabel renders a <Text>, so it becomes a <div> and React Native
            Web has no way to associate it with the box underneath: every raw
            TextInput on this screen announced as "edit, blank" (WCAG 4.1.2 /
            3.3.2, Level A). Each one now names itself after the caption sitting
            over it, word for word, so what is heard matches what is read. */}
        <TextInput accessibilityLabel="Event description, required" value={eventDescription} onChangeText={setEventDescription} placeholder="e.g. Sarah’s 40th birthday" placeholderTextColor={colors.textDim} style={styles.input} />

        {lookups.eventTypes.length > 0 && (
          <>
            <View style={styles.spacer2} />
            <FieldLabel>Event type</FieldLabel>
            <Select title="Event type" value={eventType} options={lookups.eventTypes.map((t) => ({ value: t, label: t }))} onChange={setEventType} placeholder="Choose an event type" />
          </>
        )}

        <View style={styles.spacer2} />
        <FieldLabel required>No. of attendees</FieldLabel>
        <TextInput accessibilityLabel="No. of attendees" value={attendees} onChangeText={setAttendees} placeholder="e.g. 40" placeholderTextColor={colors.textDim} keyboardType="numeric"
          style={[styles.input, overCapacity && styles.invalid]} aria-invalid={overCapacity || undefined} />
        {capacity != null && !overCapacity && <Text style={styles.hint}>{venue.name} holds up to {capacity} people.</Text>}
        {overCapacity && <Text accessibilityRole="alert" style={styles.warnText}>{venue.name} holds up to {capacity} people. Please lower the number or choose a larger venue.</Text>}

        <View style={styles.spacer2} />
        <FieldLabel required>Event date</FieldLabel>
        <DateField label="Event date" value={date} onChange={setDate} placeholder="Choose a date" />
        {/* The server's answer for the date that was picked, in its own words —
            shown here, next to the field, rather than saved for the submit. */}
        {!!openDay && !openDay.bookable && (
          <View style={styles.closedBox}>
            <Text style={styles.closedText}>{openDay.reason}</Text>
            {nextOpen.length > 0 && (
              <>
                <Text style={styles.closedHint}>Next available dates:</Text>
                <View style={styles.dayChips}>
                  {nextOpen.map((d) => (
                    <Pressable accessibilityRole="button" key={d.date} onPress={() => setDate(d.date)} style={styles.dayChip}>
                      <Text style={styles.dayChipText}>{new Date(`${d.date}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short' })}</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}
          </View>
        )}
        {!!openDay && openDay.bookable && !!openDay.openTime && openings?.hoursConfigured && (
          <Text style={styles.hint}>Open {openDay.openTime}–{openDay.closeTime} on {openDay.weekday}s.</Text>
        )}

        <View style={styles.spacer2} />
        <FieldLabel required>Event duration</FieldLabel>
        <Select value={durationMinutes} options={durations} onChange={(v) => setDurationMinutes(v || String(minMinutes))} title="Event duration" />
        <Text style={styles.hint}>{venue.name} is hired for at least {fmtDur(minMinutes)}, in steps of {stepMinutes} minutes.</Text>

        {(venue.fields || []).map((f) => (
          <View key={f.fieldKey} style={[styles.top2, missingKey === f.fieldKey && !String(intake[f.fieldKey] || '').trim() && styles.missingField]}>
            <FieldLabel required={f.isRequired}>{f.label}</FieldLabel>
            {f.fieldType === 'select'
              ? <Select title={f.label} value={intake[f.fieldKey] || null} options={(f.options || []).map((o) => ({ value: o, label: o }))} onChange={(v) => setIntakeVal(f.fieldKey, v || '')} placeholder="Choose…" />
              : (f.fieldType === 'yesno' || f.fieldType === 'checkbox')
                ? <YesNo label={f.label} value={intake[f.fieldKey] === 'Yes' ? true : intake[f.fieldKey] === 'No' ? false : null} onChange={(v) => setIntakeVal(f.fieldKey, v ? 'Yes' : 'No')} />
                : <TextInput accessibilityLabel={`${f.label}${f.isRequired ? ', required' : ''}`} value={intake[f.fieldKey] || ''} onChangeText={(v) => setIntakeVal(f.fieldKey, v)} placeholderTextColor={colors.textDim} style={styles.input} />}
          </View>
        ))}

        <View style={styles.spacer3} />
        <FieldLabel>Have you allowed additional set up and pack down time in your booking duration?</FieldLabel>
        <YesNo label="Have you allowed additional set up and pack down time in your booking duration?" value={setupTime} onChange={setSetupTime} />
        {setupTime === false && <Text accessibilityRole="alert" style={styles.warnText}>Your booking needs to include the time to set up and pack down. Please lengthen the event duration above, then answer Yes to continue.</Text>}

        <View style={styles.spacer3} />
        <FieldLabel>Is this a recurring booking?</FieldLabel>
        <Select title="Is this a recurring booking?" value={pattern} options={PATTERNS} onChange={(v) => setPattern(v || 'none')} />
        {repeats && (
          <View style={styles.sub}>
            <View style={styles.everyRow}>
              <Text style={styles.everyText}>Repeat every</Text>
              <TextInput accessibilityLabel={`Repeat every how many ${pattern === 'daily' ? 'days' : pattern === 'weekly' ? 'weeks' : 'months'}`} value={interval} onChangeText={setInterval} keyboardType="numeric" style={styles.everyInput} />
              <Text style={styles.everyText}>{pattern === 'daily' ? 'day(s)' : pattern === 'weekly' ? 'week(s)' : 'month(s)'}</Text>
            </View>
            {pattern === 'weekly' && (
              <>
                <Text style={styles.dayLabel}>On these days</Text>
                {/* Seven tick boxes drawn as circles: which days were on was the
                    fill colour alone (WCAG 1.4.1) and absent from the tree
                    (WCAG 4.1.2). Each is also named in full, because "T" is
                    Tuesday on one of them and Thursday on the other. */}
                <View style={styles.dowRow}>
                  {DOW.map(([val, lbl], i) => { const d = Number(val); const on = days.includes(d); return (
                    <Pressable accessibilityRole="checkbox" key={i} onPress={() => toggleDay(d)}
                      accessibilityLabel={DOW_NAMES[d]}
                      accessibilityState={{ checked: on }}
                      aria-checked={on}
                      style={[styles.dow, on && styles.dowOn]}><Text style={[styles.dowText, on && styles.onBrand]}>{lbl}</Text></Pressable>); })}
                </View>
                <Text style={styles.hint}>Defaults to the booking day if none are picked.</Text>
              </>
            )}
            <View style={styles.spacer2} />
            <Text style={styles.dayLabel}>Ends</Text>
            <View style={styles.endRow} accessibilityRole="radiogroup" accessibilityLabel="When does the repeat end?">
              <Pressable accessibilityRole="radio" accessibilityLabel="After a number of times" accessibilityState={{ checked: endMode === 'count' }} aria-checked={endMode === 'count'} onPress={() => setEndMode('count')} style={[styles.endOpt, endMode === 'count' && styles.endOptOn]}><Text style={[styles.endText, endMode === 'count' && styles.onBrand]}>After N times</Text></Pressable>
              <Pressable accessibilityRole="radio" accessibilityLabel="By date" accessibilityState={{ checked: endMode === 'until' }} aria-checked={endMode === 'until'} onPress={() => setEndMode('until')} style={[styles.endOpt, endMode === 'until' && styles.endOptOn]}><Text style={[styles.endText, endMode === 'until' && styles.onBrand]}>By date</Text></Pressable>
            </View>
            {endMode === 'count'
              ? <TextInput accessibilityLabel="Ends after how many times" value={count} onChangeText={setCount} keyboardType="numeric" placeholder="Number of times" placeholderTextColor={colors.textDim} style={[styles.input, styles.top2]} />
              : <View style={styles.top2}><DateField label="Ends by date" value={until || null} onChange={setUntil} placeholder="End by DD/MM/YYYY" /></View>}
            <Text style={styles.hint}>Each date is checked against the venue — any the venue can’t take (already booked, or a day it’s closed) are skipped and the rest are booked.</Text>
          </View>
        )}

        {!!preview && <Estimate preview={preview} />}
      </Screen>
    );
  }

  // ---- Step 2: Booking Time -------------------------------------------------
  if (step === 'time') {
    const hrs = dur / 60;
    const free = (slots || []).filter((s) => !s.taken).length;
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>} title={`Book — ${venue.name}`} onBack={back}
        footer={<View style={styles.rowGap}>
          <Button title="Back" variant="ghost" onPress={back} style={styles.fill} />
          <Button title="Next: details" onPress={goExtras} style={styles.flex1_4} disabled={!slot} />
        </View>}>
        {header}{crumb}
        <Text style={styles.timeHead}>Available start times on {date} for a {hrs === 1 ? '1-hour' : `${hrs}-hour`} booking:</Text>
        {slots === null && <View style={styles.padded}><Loading label="Finding available times…" /></View>}
        {/* When there is nothing to offer, the server says why (closed that day, too
            little notice, everything taken). Its wording beats a guess made here. */}
        {slots !== null && free === 0 && <Text style={styles.empty}>{slotNote || 'No free slots that day — go back and try another date or a shorter duration.'}</Text>}
        {/* One start time is chosen out of the row, and the chosen one was drawn
            in the brand colour and nothing else (WCAG 1.4.1, 4.1.2). */}
        <View style={styles.slotWrap} accessibilityRole="radiogroup" accessibilityLabel="Available start times">
          {(slots || []).map((s) => {
            const on = slot?.start === s.start;
            if (s.taken) return <View key={s.start} style={[styles.slot, styles.slotTaken]}><Text style={styles.slotTakenText}>{s.start}–{s.end}</Text></View>;
            return <Pressable accessibilityRole="radio" key={s.start} onPress={() => setSlot(s)}
              accessibilityLabel={`${s.start} to ${s.end}`}
              accessibilityState={{ checked: on }}
              aria-checked={on}
              style={[styles.slot, on && styles.slotOn]}><Text style={[styles.slotText, on && styles.onBrand]}>{s.start}–{s.end}</Text></Pressable>;
          })}
        </View>
        {slots !== null && (slots || []).length > 0 && <Text style={styles.hint}>{free} of {(slots || []).length} start time{(slots || []).length === 1 ? '' : 's'} available{free < (slots || []).length ? ' — greyed times are already booked' : ''}.</Text>}
        {!!preview && <Estimate preview={preview} />}
      </Screen>
    );
  }

  // ---- Step 3: Additional Details -------------------------------------------
  if (step === 'extras') {
    const minCover = venue.minPublicLiability;
    return (
      <Screen footerNote={<Banner kind="error">{error}</Banner>} title={`Book — ${venue.name}`} onBack={back}
        footer={<View style={styles.rowGap}>
          <Button title="Back" variant="ghost" onPress={back} style={styles.fill} />
          <Button title="Next: payment" onPress={goPay} style={styles.flex1_4} />
        </View>}>
        {header}{crumb}

        <FieldLabel>Is this a special event?</FieldLabel>
        <YesNo label="Is this a special event?" value={specialEvent} onChange={setSpecialEvent} />

        {Number(venue.applicationFee) > 0 && (
          <>
            <View style={styles.spacer3} />
            {/* 26 November testing: a resident starting a booking has not paid an
                application fee for it yet, so the question is not asked. */}
            <Text style={styles.hint}>An application fee of {money(venue.applicationFee)} applies to this booking.</Text>
          </>
        )}

        {minCover != null && (
          <View style={styles.insBox}>
            <Text style={styles.insHead}>Public-liability insurance</Text>
            <Text style={styles.insText}>This venue requires a minimum public-liability cover of {money(minCover)}.</Text>
            <View style={styles.spacer2} />
            <FieldLabel>Does your cover meet the minimum?</FieldLabel>
            <YesNo label="Does your cover meet the minimum?" value={insuranceMeets} onChange={setInsuranceMeets} />
            {insuranceMeets === true && (
              <>
                <Text style={styles.hint}>Please attach your certificate of currency (PDF or photo).</Text>
                <Pressable accessibilityRole="button" onPress={attachInsurance} style={styles.upload}>
                  <Ionicons name={insuranceDoc ? 'document-attach' : 'cloud-upload-outline'} size={18} color={colors.brand} />
                  <Text style={styles.uploadText} numberOfLines={1}>{insuranceDoc ? insuranceDoc.filename : 'Attach certificate (PDF or photo)'}</Text>
                </Pressable>
              </>
            )}
            {insuranceMeets === false && Number(venue.insuranceFee) > 0 && (
              <Text style={styles.hint}>An insurance fee of {money(venue.insuranceFee)} applies where cover doesn’t meet the minimum.</Text>
            )}
          </View>
        )}
        {!!preview && <Estimate preview={preview} note="Your answers above can add or remove the application and insurance fees, so the estimate updates as you answer." />}
      </Screen>
    );
  }

  // ---- Step 4: Payment Selection --------------------------------------------
  const series = (costs as any)?.series ? (costs as any) : null;
  const repeatsNote = series ? ` · ${series.count} date${series.count === 1 ? '' : 's'}` : '';
  return (
    <Screen footerNote={<Banner kind="error">{error}</Banner>} title={`Book — ${venue.name}`} onBack={back} footer={<Button title="Back" variant="ghost" onPress={back} />}>
      {header}{crumb}
      <Text style={styles.timeHead}>{date ? new Date(`${date}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : ''} · {slot?.start} to {slot?.end}{repeatsNote}</Text>

      {costs === null ? <View style={styles.padded}><Loading label="Calculating…" /></View> : (
        <View style={styles.costBox}>
          <View style={styles.tblHead}>
            <Text style={[styles.th, styles.flex2_4]}>Fee</Text>
            <Text style={[styles.th, styles.thNum]}>Qty</Text>
            <Text style={[styles.th, styles.thNum]}>Amount</Text>
            <Text style={[styles.th, styles.thNum]}>GST</Text>
          </View>
          {costs.lines.map((l, i) => (
            <View key={i} style={styles.tblRow}>
              <View style={styles.flex2_4}>
                <Text style={styles.tdLabel}>{l.label}</Text>
                {!!l.note && <Text style={styles.tdNote}>{l.note}</Text>}
              </View>
              <Text style={[styles.td, styles.thNum]}>{Number.isInteger(l.qty) ? l.qty : l.qty.toFixed(2)}</Text>
              <Text style={[styles.td, styles.thNum]}>{money(l.amount)}</Text>
              <Text style={[styles.td, styles.thNum]}>{l.gstApplies ? money(l.gst) : '—'}</Text>
            </View>
          ))}
          <View style={styles.tblTotal}>
            <Text style={[styles.totLabel, styles.flex2_4]}>{Number(costs.bondAmount) > 0 ? 'Total, with the refundable bond' : 'Total fee'}</Text>
            <Text style={[styles.totVal, styles.thNum]} />
            <Text style={[styles.totVal, styles.thNum]}>{money(costs.grandTotal)}</Text>
            <Text style={[styles.totVal, styles.thNum]}>{money(costs.totalGst)}</Text>
          </View>
          {/* What the card is charged, said in the same words the booking's own
              Pay screen uses, so the numbers on the two screens are the same
              numbers: the fees, then the card surcharge on top, and the bond
              apart because it is not part of the card payment. */}
          <PayableSummary costs={costs} surchargePct={Number((costs as any)?.cardSurchargePct) || 0} />
          {series && (
            <View style={styles.top3}>
              <Text style={styles.prompt}>The {series.count} dates in this booking</Text>
              <Text style={styles.hint}>{series.count} × {fmtHours(series.hoursEach)} = {fmtHours(series.hours)}. Each date is charged the same; the one-off fees are added once.</Text>
              {(series.occurrences || []).map((o: any) => (
                <View key={o.seq} style={styles.occRow}>
                  <Text style={[styles.tdLabel, styles.flex1_6, !o.available && styles.textDim]}>{fmtWhen(o.startAt, o.endAt)}</Text>
                  <Text style={[styles.td, styles.thNum, !o.available && styles.textDim]}>{o.available ? money(o.dateFee ?? o.total) : 'Not available'}</Text>
                </View>
              ))}
              {Number(series.oneOffFees) > 0 && (
                <View style={styles.occRow}><Text style={[styles.tdLabel, styles.flex1_6]}>One-off fees (application, insurance), once</Text><Text style={[styles.td, styles.thNum]}>{money(series.oneOffFees)}</Text></View>
              )}
              {series.requested > series.count && <Text style={styles.hint}>{series.requested - series.count} of the dates cannot be booked and will be skipped; you are not charged for them.</Text>}
            </View>
          )}
        </View>
      )}

      {extras.length > 0 && (
        <View style={styles.top3}>
          <Text style={styles.prompt}>Add equipment to your hire (optional)</Text>
          {extras.map((x) => {
            const q = wanted[x.id] || 0;
            return (
              <View key={x.id} style={styles.rowCentredPadded}>
                <View style={styles.fill}><Text style={styles.tdLabel}>{x.name}</Text><Text style={styles.tdNote}>{money(x.unitPrice)} per {x.priceBasis}</Text></View>
                <Button title="−" variant="ghost" onPress={() => reprice({ ...wanted, [x.id]: Math.max(0, q - 1) })} accessibilityLabel={`One fewer ${x.name}`} style={styles.button} />
                <Text style={[styles.td, styles.textCentre]} accessibilityLabel={`${q} ${x.name}`}>{q}</Text>
                <Button title="+" variant="ghost" onPress={() => reprice({ ...wanted, [x.id]: Math.min(x.quantity, q + 1) })} accessibilityLabel={`One more ${x.name}`} style={styles.button} />
              </View>
            );
          })}
        </View>
      )}

      {terms && (
        <View style={[styles.costBox, styles.top3]}>
          <Text style={styles.prompt}>{terms.title} (version {terms.version})</Text>
          {showTerms ? <Text style={styles.hint}>{terms.body}</Text> : null}
          <Pressable accessibilityRole="button" onPress={() => setShowTerms(!showTerms)}><Text style={[styles.hint, styles.textUnderlined]}>{showTerms ? 'Hide the terms' : 'Read the terms'}</Text></Pressable>
          <CheckRow label="I have read and accept the hire terms" value={termsAccepted} onChange={setTermsAccepted} />
        </View>
      )}

      <View style={styles.spacer3} />
      <Text style={styles.prompt}>Please choose one of the following options:</Text>
      <PayOption icon="card" title="Pay now and confirm this booking" note="Confirm your booking and pay by card now." onPress={() => submit('now')} disabled={busy} primary />
      {/* What makes these two different was not said (13 November resident
          testing). "Pay within 2 hours" MAKES the booking and asks for the money
          today; "Hold" makes NO booking and charges nothing while the resident
          decides. Each now says which it is, in its first few words. */}
      <PayOption icon="time-outline" title="Book now, pay within 2 hours" note="Your booking is made now. Pay for it from Tentative Bookings within 2 hours, or it is cancelled and the time is released." onPress={() => submit('within_2h')} disabled={busy} />
      {/* A provisional hold, offered only where the council's policy allows a
          resident to place one (the server resolves the venue override and the
          council default and tells us in `venue.tentative`). The app used to list
          "Tentative Bookings" with no way on earth to make one. */}
      {venue.tentative?.enabled && (
        <PayOption icon="bookmark-outline" title={`Just hold the time for ${venue.tentative.holdHours} hours (not booked yet)`}
          note={`Nothing is booked or charged yet. We keep the time for you while you decide. Confirm it from Tentative Bookings within ${venue.tentative.holdHours} hours, or the hold ends.`}
          onPress={() => submit('now', true)} disabled={busy} />
      )}
      <PayOption icon="close-circle-outline" title="Cancel this booking" note="Discard this booking." onPress={() => navigation.goBack()} disabled={busy} />
    </Screen>
  );
}

// ---- small building blocks --------------------------------------------------
/** Durations from the venue's minimum, in its own steps, up to twelve hours. */
function durationOptions(min: number, step: number): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let m = Math.ceil(min / step) * step; m <= 12 * 60 && out.length < 60; m += step) out.push({ value: String(m), label: fmtDur(m) });
  return out;
}
function fmtDur(m: number) {
  const h = Math.floor(m / 60), r = m % 60;
  return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', r ? `${r} minutes` : ''].filter(Boolean).join(' ') || '0 minutes';
}
function fmtHours(h: any) { const n = Number(h) || 0; return `${Number.isInteger(n) ? n : n.toFixed(2).replace(/0$/, '')} hour${n === 1 ? '' : 's'}`; }
function fmtWhen(startAt: string, endAt: string) {
  const s = new Date(startAt), e = new Date(endAt);
  const t = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  return `${s.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}, ${t(s)} to ${t(e)}`;
}

/** The running estimate on the date and time steps: the fees, and the bond
 *  apart, so the number does not seem to change when the bond is left out of
 *  the card payment later. For a repeat it is the whole series. */
function Estimate({ preview, note }: { preview: any; note?: string }) {
  const styles = useStyles();
  const isSeries = !!preview?.series;
  const bond = Number(preview.bondAmount) || 0;
  /* THE SAME THREE NUMBERS ON EVERY STEP (13 November testing, both apps). The
     estimate said the fees without the bond, the payment step's table said a
     total WITH the bond, and the card was charged the fees again without it,
     so the booking seemed to cost three different amounts. Every step now says
     the fees, the bond and the total in that order, with the same words the
     payment step's table uses. */
  return (
    <View style={styles.estBoxCol}>
      <Text style={styles.estLabel}>Estimated cost{isSeries ? ` for ${preview.count} date${preview.count === 1 ? '' : 's'}` : ''}</Text>
      <View style={styles.occRow}><Text style={[styles.totLabel, styles.flex1_6]}>Fees to pay</Text><Text style={[styles.estVal, styles.thNum]}>{money(preview.total)}</Text></View>
      {bond > 0 && <View style={styles.occRow}><Text style={[styles.tdLabel, styles.flex1_6]}>Refundable bond (not part of the card payment)</Text><Text style={[styles.td, styles.thNum]}>{money(bond)}</Text></View>}
      <Text style={styles.hint}>{note || 'Evening and weekend hours can be charged at the after-hours rate, so the estimate updates when you choose a start time.'}</Text>
    </View>
  );
}

/** Fees, card surcharge and what the card is charged, and the bond apart. */
function PayableSummary({ costs, surchargePct }: { costs: any; surchargePct: number }) {
  const styles = useStyles();
  const fees = Number(costs.total) || 0;
  const sur = surchargePct > 0 ? Math.round(fees * surchargePct) / 100 : 0;
  return (
    <View style={styles.top2}>
      <View style={styles.occRow}><Text style={[styles.tdLabel, styles.flex1_6]}>Fees to pay</Text><Text style={[styles.td, styles.thNum]}>{money(fees)}</Text></View>
      {sur > 0 && <View style={styles.occRow}><Text style={[styles.tdLabel, styles.flex1_6]}>Card surcharge ({surchargePct}%)</Text><Text style={[styles.td, styles.thNum]}>{money(sur)}</Text></View>}
      {sur > 0 && <View style={styles.occRow}><Text style={[styles.totLabel, styles.flex1_6]}>Charged to your card</Text><Text style={[styles.totVal, styles.thNum]}>{money(fees + sur)}</Text></View>}
      {Number(costs.bondAmount) > 0 && <Text style={styles.hint}>The refundable bond of {money(costs.bondAmount)} is not part of the card payment. It is held by the council and returned after your event.</Text>}
    </View>
  );
}

/**
 * Yes and No are one answer, not two buttons. Which of them was chosen was a
 * background colour and nothing more (WCAG 1.4.1), and React Native Web 0.19
 * maps no part of accessibilityState, so the accessibility tree said nothing
 * either (WCAG 4.1.2). `label` names the group after the question above it, so
 * a screen reader does not read "Yes, No" with no idea what was asked.
 */
function YesNo({ value, onChange, label }: { value: boolean | null; onChange: (v: boolean) => void; label: string }) {
  const styles = useStyles();
  return (
    <View style={styles.yesNo} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {[['Yes', true], ['No', false]].map(([lbl, val]) => {
        const on = value === val;
        return <Pressable accessibilityRole="radio" accessibilityLabel={lbl as string} accessibilityState={{ checked: on }} aria-checked={on} key={lbl as string} onPress={() => onChange(val as boolean)} style={[styles.yn, on && styles.ynOn]}><Text style={[styles.ynText, on && styles.onBrand]}>{lbl as string}</Text></Pressable>;
      })}
    </View>
  );
}

function PayOption({ icon, title, note, onPress, disabled, primary }: { icon: any; title: string; note: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.payOpt, primary && styles.payOptPrimary, pressed && styles.pressed, disabled && styles.pressFaded]}>
      <Ionicons name={icon} size={22} color={primary ? colors.onBrand : colors.brand} />
      <View style={styles.fill}>
        <Text style={[styles.payTitle, primary && styles.onBrand]}>{title}</Text>
        <Text style={[styles.payNote, primary && styles.onBrand]}>{note}</Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  missingField: { borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerBg, borderRadius: radius.md, padding: spacing(2) },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text },
  progress: { flexDirection: 'row', gap: 6, marginBottom: spacing(2) },
  pip: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.line },
  pipOn: { backgroundColor: colors.brand },
  crumb: { color: colors.brand, fontWeight: '700', fontSize: fs(12.5), marginBottom: spacing(3) },
  forWho: { color: colors.textDim, fontSize: fs(13), marginBottom: spacing(3) },
  prompt: { color: colors.text, fontWeight: '700', fontSize: fs(14), marginBottom: spacing(2) },
  sub: { borderLeftWidth: 3, borderLeftColor: colors.brandLight, paddingLeft: spacing(3), marginTop: spacing(2) },
  everyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  everyText: { color: colors.text, fontSize: fs(14) },
  everyInput: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 8, fontSize: fs(15), color: colors.text, width: 60, textAlign: 'center' },
  dayLabel: { color: colors.text, fontWeight: '600', fontSize: fs(13), marginTop: spacing(3), marginBottom: spacing(2) },
  dowRow: { flexDirection: 'row', gap: 6 },
  dow: { width: 36, height: 36, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  dowOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  dowText: { color: colors.brand, fontWeight: '700', fontSize: fs(13) },
  endRow: { flexDirection: 'row', gap: 8 },
  endOpt: { flex: 1, paddingVertical: 9, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.brand, alignItems: 'center', backgroundColor: colors.white },
  endOptOn: { backgroundColor: colors.brand },
  endText: { color: colors.brand, fontWeight: '600', fontSize: fs(13) },
  hint: { color: colors.textDim, fontSize: fs(12), marginTop: 6, lineHeight: 17 },
  // a date the venue can't take, with the ones it can
  closedBox: { marginTop: spacing(2), backgroundColor: tint.orange.bg, borderRadius: radius.md, padding: spacing(3) },
  closedText: { color: tint.orange.fg, fontSize: fs(13), fontWeight: '600', lineHeight: 18 },
  closedHint: { color: colors.textDim, fontSize: fs(12), marginTop: spacing(2) },
  dayChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  dayChip: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 11, paddingVertical: 5, backgroundColor: colors.white },
  dayChipText: { color: colors.brand, fontWeight: '600', fontSize: fs(12.5) },
  // dates in a series the venue could not take
  skipRow: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: spacing(3), marginBottom: spacing(2), backgroundColor: colors.white },
  skipDate: { color: colors.text, fontWeight: '700', fontSize: fs(13.5) },
  skipWhy: { color: colors.textDim, fontSize: fs(12.5), marginTop: 3, lineHeight: 17 },
  // estimate
  estBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing(3), backgroundColor: tint.green.bg, borderRadius: radius.md, paddingHorizontal: spacing(3), paddingVertical: spacing(2) },
  estBoxCol: { marginTop: spacing(3), backgroundColor: tint.green.bg, borderRadius: radius.md, paddingHorizontal: spacing(3), paddingVertical: spacing(2), gap: 2 },
  warnText: { color: colors.danger, fontSize: fs(13), lineHeight: 18, marginTop: spacing(1), marginBottom: spacing(1) },
  occRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.line },
  estLabel: { color: colors.text, fontWeight: '600', fontSize: fs(13) },
  estVal: { color: tint.green.fg, fontWeight: '800', fontSize: fs(17) },
  // Yes/No
  yesNo: { flexDirection: 'row', gap: 10 },
  yn: { flex: 1, paddingVertical: 11, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.brand, alignItems: 'center', backgroundColor: colors.white },
  ynOn: { backgroundColor: colors.brand },
  ynText: { color: colors.brand, fontWeight: '700', fontSize: fs(14) },
  // time slots
  timeHead: { color: colors.text, fontSize: fs(13.5), fontWeight: '600', marginBottom: spacing(3), lineHeight: 19 },
  slotWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slot: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  slotOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  slotText: { color: colors.text, fontWeight: '600', fontSize: fs(13.5) },
  slotTaken: { backgroundColor: colors.calendarOffBg, borderColor: colors.calendarOffLine },
  slotTakenText: { color: colors.calendarOffText, fontWeight: '600', fontSize: fs(13.5), textDecorationLine: 'line-through' },
  empty: { color: colors.textDim, fontSize: fs(14), textAlign: 'center', paddingVertical: spacing(4) },
  // insurance
  insBox: { marginTop: spacing(3), backgroundColor: tint.blue.bg, borderRadius: radius.md, padding: spacing(3) },
  insHead: { color: colors.text, fontWeight: '800', fontSize: fs(14), marginBottom: 4 },
  insText: { color: colors.text, fontSize: fs(13), lineHeight: 18 },
  upload: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: spacing(2), borderWidth: 1, borderColor: colors.brand, borderStyle: 'dashed', borderRadius: radius.sm, padding: spacing(3), backgroundColor: colors.white },
  uploadText: { color: colors.brand, fontWeight: '600', fontSize: fs(13.5), flex: 1 },
  // costs table
  costBox: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3) },
  tblHead: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: 6, marginBottom: 4 },
  th: { color: colors.textDim, fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase' },
  thNum: { flex: 1, textAlign: 'right' },
  tblRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.brandTint },
  tdLabel: { color: colors.text, fontSize: fs(13), fontWeight: '500' },
  tdNote: { color: colors.textDim, fontSize: fs(10.5), marginTop: 2, lineHeight: 14 },
  td: { color: colors.text, fontSize: fs(13) },
  tblTotal: { flexDirection: 'row', alignItems: 'center', paddingTop: 8, marginTop: 2 },
  totLabel: { color: colors.text, fontSize: fs(14), fontWeight: '800' },
  totVal: { color: colors.text, fontSize: fs(14), fontWeight: '800' },
  // payment options
  payOpt: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: spacing(3), marginBottom: spacing(2), backgroundColor: colors.white },
  payOptPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
  payTitle: { color: colors.text, fontWeight: '800', fontSize: fs(14.5) },
  payNote: { color: colors.textDim, fontSize: fs(12), marginTop: 2, lineHeight: 16 },
  /* moved from inline styles (Styling R3) */
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_3: { flex: 1.3 },
  rowGapBottom: { flexDirection: 'row', gap: 10, marginBottom: spacing(3) },
  spacer2: { height: spacing(2) },
  invalid: { borderColor: colors.danger },
  top2: { marginTop: spacing(2) },
  spacer3: { height: spacing(3) },
  onBrand: { color: colors.onBrand },
  flex1_4: { flex: 1.4 },
  padded: { paddingVertical: spacing(4) },
  flex2_4: { flex: 2.4 },
  top3: { marginTop: spacing(3) },
  flex1_6: { flex: 1.6 },
  textDim: { color: colors.textDim },
  rowCentredPadded: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing(1) },
  button: { minWidth: 44 },
  textCentre: { minWidth: 32, textAlign: 'center' },
  textUnderlined: { textDecorationLine: 'underline' },
  pressed: { opacity: 0.85 },
  pressFaded: { opacity: 0.5 },
}));
