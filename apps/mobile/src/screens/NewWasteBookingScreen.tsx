import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, makeStyles, fs } from '../theme';
import { Banner, Button, Loading, PrivacyNote } from '../components/ui';
import { CheckRow, FieldLabel, Select } from '../components/inputs';
import { DateField } from '../components/Calendar';
import { Screen } from '../components/Screen';
import { portal } from '../api/portal';
import { PortalProperty, UploadImage } from '../api/types';
import { PickedImage } from '../util/image';
import { PhotoChooser } from '../components/PhotoChooser';
import type { AppScreenProps } from '../navigation/types';
import { money } from '../util/format';


type WasteType = Awaited<ReturnType<typeof portal.wasteTypes>>[number];
type BookableDay = Awaited<ReturnType<typeof portal.wasteBookableDays>>['days'][number];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const niceDate = (s: string) => { const x = new Date(s + 'T00:00:00'); return isNaN(x.getTime()) ? s : x.toLocaleDateString('en-AU', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }); };

/** The first sentence of the server's reason for a day, for the cell's name.
 *  The full wording still goes in the banner when the day is pressed; a name is
 *  read out before anything else on the cell, so it carries the fact and not the
 *  instruction that follows it. */
const firstSentence = (s: string) => { const m = /^[^.]*\./.exec(s.trim()); return (m ? m[0] : s.trim()).trim(); };

/* =============================================================================
 * THE ONE PROP REACT NATIVE WEB'S `Pressable` DOES NOT THROW AWAY
 *
 * The rule everywhere else in this app is "write the aria attribute out by hand,
 * because react-native-web 0.19 maps aria-* and ignores accessibilityState". On
 * a Pressable that rule is not enough, and this is the second audit to find the
 * same 26 cells in the same state, so the reason is written down here.
 *
 * Pressable renders a View like this (exports/Pressable/index.js):
 *
 *     React.createElement(View, _extends({}, rest, pressEventHandlers, {
 *       'aria-disabled': disabled,        // <- its own `disabled` PROP
 *       ...
 *       tabIndex: _tabIndex
 *     }))
 *
 * `rest` is everything the caller passed, and it is spread FIRST. So an
 * `aria-disabled` written by hand on a Pressable is overwritten, one line later,
 * by the value of `disabled` — which for a cell that stays pressable is
 * `undefined`. The attribute never reaches the DOM. It was measured absent on
 * the shipped build on all 26 unavailable cells, with the source sitting there
 * reading as though it said otherwise, which is exactly why it survived a fix
 * and a re-audit.
 *
 * That leaves two honest ways to say "disabled" on a Pressable:
 *
 *   `disabled`                 sets aria-disabled AND stops the press. Right for
 *                              a cell that has nothing to say; wrong for one
 *                              whose whole job is to explain itself when pressed.
 *   `accessibilityDisabled`    the prop createDOMProps reads for the same
 *                              attribute (`disabled = ariaDisabled ||
 *                              accessibilityDisabled`) and the one Pressable
 *                              does not touch. State without silence.
 *
 * `aria-disabled` is passed too, for the native builds, where React Native 0.76
 * maps it into accessibilityState. It is dead weight on the web and it is kept
 * so a reader of this call site sees the state declared in the ordinary way.
 * Anything that tries this on a Pressable somewhere else must check the built
 * DOM, not the source.
 * ===========================================================================*/
const unavailable = (off: boolean) => (off ? { accessibilityDisabled: true, 'aria-disabled': true } : {});

/**
 * The collection-day calendar.
 *
 * Every day it offers comes from the server, and that is the whole point. Which
 * weekdays a council runs collections on, how many pickups each day takes, how
 * many are already booked and how much notice the collection type needs are all
 * council configuration that changes without an app release — and they are
 * exactly what the booking endpoint refuses on. The old screen showed an
 * unrestricted calendar and let the resident pick any day, so most choices came
 * back as "Collections don't run on Fridays" only after they had filled the
 * whole form in; on a council running Mondays and Tuesdays only, five days in
 * seven were dead ends. Duplicating those rules in the client would not fix it
 * either — it would just move the disagreement to the next time a council
 * changed its parameters. So the client asks, and renders what it is told:
 * `bookable` days are selectable, everything else is dimmed and explains itself
 * when tapped.
 */
function CollectionCalendar({ month, onMonthChange, selected, onSelect, days, loading, onBlocked }: {
  month: { y: number; m: number };
  onMonthChange: (m: { y: number; m: number }) => void;
  selected: string | null;
  onSelect: (date: string) => void;
  days: Map<string, BookableDay>;
  loading: boolean;
  onBlocked: (reason: string) => void;
}) {
  const styles = useStyles();
  const first = new Date(month.y, month.m, 1);
  const daysIn = new Date(month.y, month.m + 1, 0).getDate();
  const cells: Array<{ day: number; date: string } | null> = [];
  for (let i = 0; i < first.getDay(); i++) cells.push(null);
  for (let d = 1; d <= daysIn; d++) cells.push({ day: d, date: iso(month.y, month.m, d) });
  while (cells.length % 7 !== 0) cells.push(null);

  const step = (delta: number) => {
    let m = month.m + delta, y = month.y;
    if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
    onMonthChange({ y, m });
  };

  // How many of the month's days the council can actually collect on, said once
  // to the whole group instead of 31 times. See `LEGEND_ID` below.
  const bookable = cells.filter((c) => c && days.get(c.date)?.bookable).length;
  const LEGEND_ID = React.useId();

  return (
    <View style={styles.calWrap}>
      <View style={styles.calHead}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous month" style={styles.pressTallCentredMiddle}  onPress={() => step(-1)}><Ionicons name="chevron-back" size={22} color={colors.brand} /></Pressable>
        <Text accessibilityRole="header" aria-level={2} style={styles.calTitle}>{MONTHS[month.m]} {month.y}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next month" style={styles.pressTallCentredMiddle}  onPress={() => step(1)}><Ionicons name="chevron-forward" size={22} color={colors.brand} /></Pressable>
      </View>
      <View style={styles.dowRow}>{DOW.map((d, i) => <Text key={i} style={styles.dowText}>{d}</Text>)}</View>
      {/* One collection day is chosen, so the grid is a named group of radios
          rather than 31 buttons that each announce a bare number, the same as
          the shared Calendar. `radio` is also one of the few roles React Native
          Web keeps in the tab order. */}
      <View style={styles.grid} accessibilityRole="radiogroup" aria-describedby={LEGEND_ID} accessibilityLabel={`Choose a collection day in ${MONTHS[month.m]} ${month.y}`}>
        {cells.map((c, i) => {
          if (!c) return <View key={i} style={styles.cell} />;
          const info = days.get(c.date);
          // A day outside the window we asked for is not "closed", it is unknown —
          // don't claim it is available and don't invent a reason for it.
          const open = !!info?.bookable;
          const isSel = selected === c.date;
          // ---- WHAT "CANNOT BE CHOSEN" COVERS, AND WHY IT IS ONE FLAG --------
          // Three situations, one consequence: the day cannot be picked. The
          // month is still being checked, the day is outside the window the
          // server answered for, or the council cannot collect on it. They were
          // declared here as two groups, and that is the defect a re-audit
          // caught twice: the disabled state was written for the first two and
          // not for the third — which is the one that covers most of the month.
          // Measured on the shipped build: 26 of 30 September cells were
          // focusable radios that the accessibility tree reported as available
          // and not disabled. `off` is now the single answer to "can the
          // resident choose this day", and everything the cell says follows it.
          const off = loading || !open;
          // Inert is narrower than unavailable: a day still being checked, or
          // one the server said nothing about, has no reason to give, so there
          // is nothing to press and it is not a place to land. A day the
          // council cannot collect on DOES have something to say, so it stays
          // pressable and stays in the tab order, and pressing it — by finger,
          // by mouse or by Enter — puts the server's reason in the banner above
          // the calendar. Taking those 26 cells out of the tab order would have
          // been the easy half of this fix and would have taken the only route
          // a keyboard has to the reason with it.
          const inert = loading || !info;
          // ---- WHAT THE CELL SAYS, AND WHAT IT STATES -----------------------
          // The chosen day was drawn as a purple square and nothing else: colour
          // alone (WCAG 1.4.1), and React Native Web 0.19 does not map
          // accessibilityState, so the tree carried no selection either (WCAG
          // 4.1.2). aria-checked is the state that goes with the radio role and
          // is what the web build reads.
          //
          // Ending the name with "not available" is worth keeping: it is the
          // sentence a screen reader says out loud. It is not what 4.1.2 asks
          // for, which is the STATE — what a reader's "list what I can press", a
          // voice-control tool, a script or a test reads instead of parsing
          // English. The name now carries the council's own reason as well, so
          // the resident learns why on arrival rather than by pressing and
          // listening for a banner; the full wording, including what to do about
          // it, still arrives in that banner.
          const dayName = new Date(c.date + 'T00:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
          const spoken = dayName + (loading ? ', not available yet, still being checked'
            // A day the server said nothing about is not "closed", it is
            // unknown. It cannot be chosen, so it says so; what it must not do
            // is invent a reason for it.
            : !info ? ', not available'
              : !open ? `, not available. ${firstSentence(info.reason || 'The council cannot collect on this day.')}` : '');
          return (
            <Pressable accessibilityRole="radio" key={i} disabled={inert}
              onPress={() => open ? onSelect(c.date) : onBlocked(info?.reason || 'That day is not available.')}
              accessibilityLabel={spoken}
              accessibilityState={{ disabled: off, selected: isSel, checked: isSel }}
              {...unavailable(off)}
              aria-checked={isSel}
              tabIndex={inert ? -1 : 0}
              style={[styles.cell, isSel && styles.cellSel]}>
              <Text style={[styles.dayText, !open && styles.dayTextOff, isSel && styles.dayTextSel]}>{c.day}</Text>
              {open && !isSel && <View style={styles.openDot} />}
            </Pressable>
          );
        })}
      </View>
      {/* The legend is the group's description rather than a loose line of text
          under it, so the one thing a resident who cannot see the grid needs —
          how many days are actually on offer, and what to do about the rest —
          is said once when they arrive in the group, instead of being left to
          31 separate announcements or not said at all. */}
      <Text nativeID={LEGEND_ID} style={styles.calLegend}>
        {loading
          ? 'Checking which days the council can collect…'
          : `${bookable === 0 ? 'No days' : bookable === 1 ? 'One day' : `${bookable} days`} in ${MONTHS[month.m]} can be booked${bookable === 0 ? ' — try the next month' : ', marked with a dot below the number'}. The rest cannot be chosen; each one says why, and choosing it shows the council's own wording.`}
      </Text>
    </View>
  );
}

/* =============================================================================
 * WHAT AN iWASTELESS LISTING ACTUALLY PUBLISHES — and why this screen now says so
 *
 * Ticking the noticeboard box takes the collection address off the booking and
 * puts it on a board that every signed-in resident can read. When the resident
 * picked one of their own properties, that address is the exact formatted
 * address on the council's property register — their house number and street —
 * and until now the app never showed it to them, never said it would be
 * published, and never said who could read it. The resident chose to list; they
 * could not see what they were disclosing. That is a consent problem rather than
 * a leak, and the remedy is consent: show the exact text, before they publish.
 *
 * The four functions below derive that text the same way the server does, so the
 * preview cannot drift into being a reassuring approximation:
 *
 *   address      waste.service.ts syncNoticeboard →
 *                  COALESCE(property.formatted_address, booking.location_text)
 *   description  "<qty>× <item>" joined, else "Household items". Never the
 *                  notes: they are for the crew (build 26).
 *   date         the chosen collection day
 *   photo        the most recent public image on the booking
 *
 * The description used to be the trap worth naming: the noticeboard showed the
 * NOTES field if it had anything in it, so "please take from the side gate, the
 * dog is friendly, ring the bell" became the public description of the listing.
 * From build 26 it never does: the notes go to the crew and the board shows the
 * items listed, which is what a neighbour needs and nothing about the household.
 *
 * CAN THE RESIDENT SHORTEN THE ADDRESS? Deliberately not here, and the screen
 * says so rather than staying quiet about it. The address on the board and the
 * address the collection truck drives to are ONE value: a control that appeared
 * to publish "Poplar Avenue" instead of "12 Poplar Avenue" could only work by
 * detaching the booking from the property record, which would take the house
 * number off the crew's run sheet and stop the council's per-property free-
 * collection count counting. A privacy control that quietly degrades the service
 * it is attached to is a trap, not a control. So what the resident gets is the
 * truth and a real choice: the exact text in front of them, an opt-in they can
 * leave unticked (the collection still happens), a listing they can take down
 * at any time — and, when they typed the collection address themselves rather
 * than choosing a property, a note that changing it above changes the board.
 * Making the two genuinely separable is a server change (a noticeboard location
 * of its own, defaulted from the property address and editable by the giver) and
 * it is written up as the next step.
 * ===========================================================================*/

/** Exactly what `syncNoticeboard` will publish as the listing's location:
 *  the chosen property's registered address, or the typed collection address. */
function publishedAddress(propertyId: string | null, properties: PortalProperty[], locationText: string): string {
  if (propertyId) return properties.find((p) => p.propertyId === propertyId)?.address || '';
  return locationText.trim();
}

/** Exactly what it will publish as the listing's description: the items, the
 *  way the server writes them, or the same two words the board shows when none
 *  are listed. The notes are never published (build 26). */
function publishedDescription(_notes: string, items: Array<{ description: string; quantity: string }>): string {
  const listed = items
    .filter((i) => i.description.trim())
    .map((i) => `${Math.max(1, Number(i.quantity) || 1)}× ${i.description.trim()}`)
    .join(', ');
  return listed || 'Household items';
}

/**
 * The disclosure itself.
 *
 * It is a plain, unmissable block rather than a line of fine print, and it sits
 * at the bottom of the form — the last thing read before "Book collection", the
 * button that publishes it. Every value in it is the value that will actually be
 * published; where something is missing it says so in the same words the board
 * will ("No photo supplied"), because a preview that quietly omits an empty
 * field teaches the resident to expect a listing that looks better than the one
 * they get.
 *
 * `accessibilityLabel` on the card gives a screen reader the whole disclosure as
 * one announcement, so it is not assembled from four unrelated lines of text.
 */
function NoticeboardDisclosure({ address, description, date, hasPhoto, fromProperty }: {
  address: string; description: string; date: string | null; hasPhoto: boolean; fromProperty: boolean;
}) {
  const styles = useStyles();
  const spoken =
    `What neighbours will see on the iWasteless noticeboard. Address: ${address || 'not set yet'}. ` +
    `Description: ${description}. ${date ? `Collection: ${niceDate(date)}. ` : ''}` +
    `${hasPhoto ? 'Your photo is included. ' : 'No photo. '}` +
    'Every resident signed in to the council app can see this. Your name is never shown.';
  return (
    <View style={styles.discloseCard} accessible accessibilityLabel={spoken}>
      <View style={styles.discloseHead}>
        <Ionicons name="eye-outline" size={16} color={tint.orange.fg} />
        <Text style={styles.discloseTitle}>What your neighbours will see</Text>
      </View>
      <Text style={styles.discloseLead}>
        Listing these items publishes the details below to every resident signed in to the council app, until your
        collection day or until you take the listing down. Your name is never shown.
      </Text>

      <View style={styles.discloseRow}>
        <Ionicons name="location" size={14} color={colors.brand} />
        <Text style={styles.discloseValue}>{address || 'Choose a property or type a collection address above.'}</Text>
      </View>
      <View style={styles.discloseRow}>
        <Ionicons name="cube-outline" size={14} color={colors.brand} />
        <Text style={styles.discloseValue}>{description}</Text>
      </View>
      {!!date && (
        <View style={styles.discloseRow}>
          <Ionicons name="calendar-outline" size={14} color={colors.brand} />
          <Text style={styles.discloseValue}>Collection: {niceDate(date)}</Text>
        </View>
      )}
      <View style={styles.discloseRow}>
        <Ionicons name={hasPhoto ? 'image' : 'image-outline'} size={14} color={colors.brand} />
        <Text style={styles.discloseValue}>{hasPhoto ? 'Your photo of the items' : 'No photo supplied'}</Text>
      </View>

      {/* Where the address came from, and what the resident can do about it.
          Two different sentences, because the two situations offer genuinely
          different amounts of control and saying the same thing in both would
          be misleading in one of them. */}
      <Text style={styles.discloseNote}>
        {fromProperty
          ? 'This is your property’s registered address. It is also the address the collection crew come to, so the board shows it as it is. If you would rather not publish your house number, leave the noticeboard box unticked — your collection still goes ahead.'
          : 'This is the collection address you typed above. Change it there and the noticeboard changes with it — but the crew collect from exactly what you type, so keep it somewhere they can find the items.'}
      </Text>
    </View>
  );
}

/** Book a waste collection (or edit one). The resident chooses the collection
 *  type, where it is, an available collection day, the items, a photo and
 *  whether to list them on the free iWasteless reuse noticeboard. */
/** The most photos one booking can hold. The server holds the same limit
 *  (PortalService.WASTE_MAX_PHOTOS). */
const MAX_WASTE_PHOTOS = 6;

export function NewWasteBookingScreen({ route, navigation }: AppScreenProps<'NewWasteBooking'>) {
  const styles = useStyles();
  const editId = route.params?.id;
  const [types, setTypes] = useState<WasteType[] | null>(null);
  const [properties, setProperties] = useState<PortalProperty[]>([]);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [locationText, setLocationText] = useState('');
  /* Which control the banner is about, and a per-instance id to point at it
   * with. See the same pattern in NewServiceRequestScreen (WCAG 3.3.1). */
  const [errorField, setErrorField] = useState<'location' | null>(null);
  const ERROR_ID = React.useId();
  const now = new Date();
  const [month, setMonth] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [date, setDate] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [items, setItems] = useState<Array<{ description: string; quantity: string }>>([{ description: '', quantity: '1' }]);
  const [intake, setIntake] = useState<Record<string, string>>({});
  const [iwasteless, setIwasteless] = useState(route.params?.iwasteless === true);
  /* Several items, so several photos (crm-2026-11-05d): the ones picked on
     this visit, and the ones already on the booking when it is edited. */
  const [photos, setPhotos] = useState<PickedImage[]>([]);
  const [existingPhotos, setExistingPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState<'book' | 'draft' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* The property's allowance for the year (9 November), said before the form
     is filled in rather than only when Book collection is refused. */
  const [allowance, setAllowance] = useState<Awaited<ReturnType<typeof portal.wasteAllowance>> | null>(null);
  const [dayNote, setDayNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // The server's verdict on each day in the month being shown, keyed by date.
  const [days, setDays] = useState<Map<string, BookableDay>>(new Map());
  const [daysLoading, setDaysLoading] = useState(true);
  const [earliest, setEarliest] = useState<string | null>(null);

  /**
   * EDITING A LIVE BOOKING: nothing may be saved until the booking has arrived.
   *
   * This screen builds its payload out of form state and sends all of it, every
   * time. So if the one request that fills the form in failed, the resident was
   * left looking at a BLANK edit form with nothing disabled, and the moment they
   * put the collection type and address back in and tapped Save, the payload
   * went out with `items: []`, `intakeData: {}` and `iwasteless: false` against a
   * live booking. The sofa and the fridge came off the crew's run sheet, the
   * answer the council requires about where the items would be left was gone,
   * and the giveaway was pulled off the iWasteless noticeboard, all silently.
   *
   * Editing a draft or a booking must never drop saved fields, so the way to
   * keep that rule when the load fails is to refuse to save at all. This is the
   * same guard, with the same "Try again", that the two lodgement wizards carry
   * (see NewServiceRequestScreen's `draftPending`); the server now also refuses
   * to read an empty list as "delete them all", so both halves hold.
   *
   * A NEW booking has nothing to lose, so it starts ready.
   */
  const [prefilled, setPrefilled] = useState(!editId);
  const [prefillError, setPrefillError] = useState<string | null>(null);
  // Bumped by the "Try again" button, to send the effect round once more.
  const [attempt, setAttempt] = useState(0);
  const prefillPending = !!editId && !prefilled;

  useEffect(() => {
    (async () => {
      setLoading(true); setPrefillError(null);
      try {
        const [t, p] = await Promise.all([portal.wasteTypes(), portal.properties()]);
        setTypes(t); setProperties(p);
        if (editId) {
          const b = await portal.wasteBooking(editId);
          setTypeId(b.typeId || null); setPropertyId(b.propertyId || null);
          if (!b.propertyId && b.location) setLocationText(b.location);
          if (b.collectionDate) { const dd = String(b.collectionDate).slice(0, 10); setDate(dd); const [Y, M] = dd.split('-').map(Number); setMonth({ y: Y, m: M - 1 }); }
          setDescription(b.description || '');
          setItems((b.items || []).length ? b.items.map((i: any) => ({ description: i.description, quantity: String(i.quantity || 1) })) : [{ description: '', quantity: '1' }]);
          setIntake(Object.fromEntries(Object.entries(b.intakeData || {}).map(([k, v]) => [k, v == null ? '' : String(v)])));
          setIwasteless(!!b.iwasteless);
          const paths = (b.photoPaths && b.photoPaths.length ? b.photoPaths : (b.photoPath ? [b.photoPath] : []));
          setExistingPhotos(paths.map((x: string) => portal.wasteBookingPhotoUri(x)));
          // Set HERE, once every field is actually in hand, and never before the
          // request goes out. It is what unlocks Save.
          setPrefilled(true);
        } else if (t.length === 1) setTypeId(t[0].id);
      } catch (e: any) {
        const why = (e?.message || '').trim() || 'Could not load this booking.';
        const ended = why.endsWith('.') ? why : `${why}.`;
        // On an edit this is not an inconvenience, it is the thing standing
        // between the resident and a booking they would otherwise save over. It
        // gets its own banner, the one that also carries the way to retry.
        if (editId) setPrefillError(`${ended} Nothing has been changed on your booking, and nothing can be until it loads. Tap “Try again”, or go back and open the booking again from your bookings.`);
        else setError(e?.message || 'Could not load the booking form.');
      }
      finally { setLoading(false); }
    })();
  }, [editId, attempt]);

  // Reload the day verdicts whenever the type or the visible month changes: the
  // lead time comes from the type and the daily capacity is live, so a calendar
  // fetched for one type must never be reused for another.
  const loadDays = useCallback(async () => {
    setDaysLoading(true);
    try {
      const from = iso(month.y, month.m, 1);
      const to = iso(month.y, month.m, new Date(month.y, month.m + 1, 0).getDate());
      const r = await portal.wasteBookableDays({ typeId, bookingId: editId || null, from, to });
      setDays(new Map(r.days.map((d) => [d.date, d])));
      setEarliest(r.earliest || null);
    } catch (e: any) {
      // Better to show no offer than a wrong one: an empty map disables the whole
      // month rather than tempting the resident into a day that would be refused.
      setDays(new Map());
      setError(e?.message || 'Could not check which collection days are available.');
    } finally { setDaysLoading(false); }
  }, [typeId, editId, month.y, month.m]);
  useEffect(() => { if (!loading) loadDays(); }, [loadDays, loading]);
  useEffect(() => {
    if (!propertyId) { setAllowance(null); return; }
    let live = true;
    portal.wasteAllowance(propertyId, date).then((a) => { if (live) setAllowance(a); }).catch(() => { if (live) setAllowance(null); });
    return () => { live = false; };
  }, [propertyId, date]);

  // A day that was fine when it was picked can stop being fine — the type changed,
  // or somebody else took the last slot — so drop a selection the server would now
  // refuse instead of letting it fail at submit.
  useEffect(() => {
    if (!date || daysLoading) return;
    const info = days.get(date);
    if (info && !info.bookable) { setDate(null); setDayNote(info.reason || 'That collection day is no longer available.'); }
  }, [days, daysLoading, date]);

  const type = useMemo(() => (types || []).find((t) => t.id === typeId) || null, [types, typeId]);
  const typeOptions = useMemo(() => (types || []).map((t) => ({ value: t.id, label: t.name })), [types]);
  const setIntakeVal = (k: string, v: string | null) => setIntake((s) => ({ ...s, [k]: v ?? '' }));
  const setItem = (i: number, patch: Partial<{ description: string; quantity: string }>) => setItems((s) => s.map((it, idx) => idx === i ? { ...it, ...patch } : it));
  const addItem = () => setItems((s) => (type?.maxItems && s.length >= type.maxItems) ? s : [...s, { description: '', quantity: '1' }]);
  const removeItem = (i: number) => setItems((s) => s.filter((_, idx) => idx !== i));
  /* THE ITEMS AND THE TYPE'S OWN "ITEMS" CHOICE ARE ONE LIST (11 November,
     Changes for Claude v1: "The Items for collection and COLLECTION DETAILS
     should be merged with the ability to add a quantity"). When the collection
     type has a choice field about the items (its label says "item"), each item
     row offers those choices, with a quantity beside it, and "Add another item"
     adds another row the same way. The field's answer is then the items chosen,
     so a council that made it required still gets it. Every other question the
     type asks stays under "Collection details". */
  /* 26 November testing: "Where will the items be placed?" names items too, but
     it asks WHERE, so its kerb and lane choices are not items. A question about
     placing or where is never the item list; with no item list the rows are
     typed. */
  const itemField = useMemo(() => (type?.fields || []).find((f) => f.fieldType === 'select' && /\bitems?\b/i.test(f.label)
    && !/\b(where|placed?|placement|location|put|left|leave|positioned?)\b/i.test(f.label) && (f.options || []).length > 0) || null, [type]);
  const otherFields = useMemo(() => (type?.fields || []).filter((f) => f !== itemField), [type, itemField]);
  const withItemAnswer = (base: Record<string, string>) => {
    if (!itemField) return base;
    const chosen = items.filter((i) => i.description.trim()).map((i) => `${i.description.trim()}${Number(i.quantity) > 1 ? ` x ${Number(i.quantity)}` : ''}`);
    return { ...base, [itemField.fieldKey]: chosen.join(', ') };
  };
  /* The camera was refused and the library opened instead — see PhotoChooser.
     It goes in this screen's own Banner, which is mounted before it has
     anything to say and is therefore a live region assistive technology was
     already watching (WCAG 4.1.3). */
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const room = Math.max(0, MAX_WASTE_PHOTOS - existingPhotos.length);
  const addPhoto = (img: PickedImage) => setPhotos((prev) => (prev.length >= room ? prev : [...prev, img]));
  const takeOrChoose = { onPicked: addPhoto, onError: setError, onNote: setPhotoNote };

  const save = async (asDraft: boolean) => {
    setError(null); setDayNote(null);
    // Belt and braces behind the disabled Save button. See `prefillPending`:
    // saving before the booking has arrived writes blanks over it.
    if (prefillPending) {
      return setError(prefillError
        ? 'This booking has not loaded, so saving now would wipe what is already on it. Tap “Try again” above to load it first.'
        : 'This booking is still loading. Please wait a moment, then try again.');
    }
    if (!typeId) return setError('Choose the type of collection.');
    if (!propertyId && !locationText.trim()) { setErrorField('location'); return setError('Choose a property or enter a collection address.'); }
    const answers = withItemAnswer(intake);
    for (const f of type?.fields || []) if (f.isRequired && !String(answers[f.fieldKey] || '').trim()) return setError(f === itemField ? 'Choose at least one item for collection.' : `"${f.label}" is required.`);
    const cleanItems = items.filter((i) => i.description.trim()).map((i) => ({ description: i.description.trim(), quantity: Math.max(1, Number(i.quantity) || 1) }));
    setBusy(asDraft ? 'draft' : 'book');
    try {
      const uploads: UploadImage[] = photos.map((ph) => ({ dataBase64: ph.dataBase64, contentType: ph.contentType, filename: ph.filename }));
      const payload = {
        typeId, propertyId: propertyId || undefined, locationText: propertyId ? undefined : locationText.trim() || undefined,
        collectionDate: date || undefined, description: description.trim() || undefined,
        items: cleanItems, intakeData: answers, iwasteless, photos: uploads.length ? uploads : undefined,
      };
      if (editId) {
        /* `clearItems` / `clearIntake` say, out loud, that an empty list here is
         * a decision rather than a form that failed to fill itself in. The
         * server preserves a stored item list and a stored set of answers when
         * an edit arrives empty WITHOUT them, which is what stops any caller
         * blanking a live booking by accident. This screen may send them because
         * `prefillPending` above guarantees the form on the resident's screen is
         * the booking as it stands, so "empty" here really does mean the
         * resident emptied it.
         *
         * Built as a variable with an explicit type, and not written inline at
         * the call: the two flags are carried by the request body but are not
         * in `editWasteBooking`'s declared parameter type, so an object literal
         * written straight into the call would be rejected as excess. */
        const editPayload: Parameters<typeof portal.editWasteBooking>[1] & { clearItems: boolean; clearIntake: boolean } = {
          ...payload,
          clearItems: cleanItems.length === 0,
          clearIntake: Object.keys(answers).length === 0,
        };
        await portal.editWasteBooking(editId, editPayload);
        /* Back to the booking itself, which is where the resident came from
           and where the change can be checked. */
        navigation.replace('WasteBookingDetail', { id: editId });
      } else {
        const made = await portal.createWasteBooking({ ...payload, asDraft });
        // Straight on to the booking just made, rather than back to the list.
        navigation.replace('WasteBookingDetail', { id: made.id, reference: made.bookingNumber });
      }
    } catch (e: any) {
      setError(e?.message || 'Could not save your booking.');
      setBusy(null);
    }
  };

  if (loading) return <Screen title={editId ? 'Edit booking' : 'Book a collection'} scroll={false}><Loading label="Loading…" /></Screen>;

  return (
    <Screen footerNote={<Banner kind="error" nativeID={ERROR_ID}>{error}</Banner>} title={editId ? 'Edit booking' : 'Book a collection'}
      footer={
        <View style={styles.rowGap}>
          <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} style={styles.fill} />
          {/* Disabled until the booking being edited has actually loaded. Saving
              a form that failed to fill itself in is not a no-op, it is a
              deletion. See `prefillPending`. */}
          <Button title={editId ? (busy === 'book' ? 'Saving…' : 'Save changes') : (busy === 'book' ? 'Booking…' : 'Book collection')} busy={busy === 'book'} disabled={prefillPending} onPress={() => save(false)} style={styles.flex1_4} />
        </View>
      }>
      {/* The failed-load notice and the way to act on it. It sits at the top of
          the form, above everything the resident might otherwise start filling
          in, because until it clears nothing on this screen can be saved. */}
      {!!prefillError && (
        <>
          <Banner kind="error">{prefillError}</Banner>
          <Button title="Try again" variant="ghost" onPress={() => setAttempt((k) => k + 1)} style={styles.bottom3} />
        </>
      )}

      <View style={styles.spacer4} />
      <FieldLabel required>Where is it?</FieldLabel>
      {properties.length > 0 && (
        <View style={styles.propWrap} accessibilityRole="radiogroup" accessibilityLabel="Which of your properties is this collection from?">
          {/* One property is collected from, and which one was carried by the
              chip's fill colour alone (WCAG 1.4.1), with nothing in the
              accessibility tree (WCAG 4.1.2). React Native Web 0.19 does not map
              accessibilityState, so aria-checked is written out by hand and
              accessibilityState stays for the native builds. */}
          {properties.map((p) => {
            const on = propertyId === p.propertyId;
            return (
              <Pressable accessibilityRole="radio" accessibilityLabel={p.address} accessibilityState={{ checked: on }} aria-checked={on} key={p.propertyId} onPress={() => { setPropertyId(on ? null : p.propertyId); if (!on) setLocationText(''); }} style={[styles.propChip, on && styles.propChipOn]}>
                <Ionicons name="home-outline" size={14} color={on ? colors.onBrand : colors.brand} />
                <Text style={[styles.propText, on && styles.onBrand]} numberOfLines={1}>{p.address}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {!!allowance && allowance.limit != null && (
        <Text style={[styles.allowance, (allowance.remaining ?? 0) <= 0 && styles.danger]} accessibilityLiveRegion="polite">
          {(allowance.remaining ?? 0) <= 0
            ? `This property has reached the maximum number of bookings for ${allowance.year} (${allowance.limit}).`
            : `${allowance.remaining} of ${allowance.limit} bookings left for this property in ${allowance.year}.`}
          {allowance.oversizedItem ? ` A booking with ${allowance.oversizedMinQty} or more of “${allowance.oversizedItem}” counts as ${allowance.oversizedCountsAs}.` : ''}
        </Text>
      )}
      {!propertyId && (
        // No visible caption of its own: the placeholder was the only name, and
        // a placeholder is gone the moment the resident types. The name says the
        // same words, so nothing heard contradicts what is read.
        <TextInput accessibilityLabel="Collection address"
          aria-invalid={errorField === 'location' ? true : undefined}
          aria-describedby={errorField === 'location' ? ERROR_ID : undefined}
          value={locationText} onChangeText={setLocationText} placeholder="Collection address" placeholderTextColor={colors.textDim} style={[styles.input, styles.top2, errorField === 'location' && styles.invalid]} />
      )}

      <View style={styles.spacer4} />
      <FieldLabel>Collection day</FieldLabel>
      {!!earliest && <Text style={styles.hint}>The earliest day we can collect is {niceDate(earliest)}.</Text>}
      {/* Not guarded behind `dayNote`, for the reason the shared Banner sets out
          at length: a live region created at the same moment as its message is
          a region nothing was watching, so the message is never announced. This
          is the banner that says why a collection day cannot be chosen, and it
          arrives without focus moving to it, which makes it a status message
          (WCAG 4.1.3). Empty it draws nothing. */}
      <Banner kind="info">{dayNote}</Banner>
      <CollectionCalendar month={month} onMonthChange={setMonth} selected={date} days={days} loading={daysLoading}
        onSelect={(d) => { setDate(d); setDayNote(null); }} onBlocked={(r) => setDayNote(r)} />
      {!!date && <Text style={styles.chosen}>Collection on {niceDate(date)}</Text>}

      {/* THE COLLECTION TYPE, UNDER THE CALENDAR (11 November, Changes for
          Claude v1). The calendar does not need a type to show the days the
          council collects; choosing one afterwards narrows them to its lead
          time, and a day it can no longer take is dropped with the reason. */}
      <View style={styles.spacer4} />
      <FieldLabel required>Collection type</FieldLabel>
      <Select title="Collection type" value={typeId} options={typeOptions} onChange={(v) => { setTypeId(v); setIntake({}); }} placeholder="Choose a collection type" />
      {type && (
        <View style={styles.typeInfo}>
          {!!type.description && <Text style={styles.desc}>{type.description}</Text>}
          <Text style={styles.entitle}>
            {type.unlimitedFree ? 'Unlimited collections at no extra cost' : ''}
            {!type.unlimitedFree && Number(type.freePerYear) > 0 ? `${type.freePerYear} free per year` : ''}
            {!type.unlimitedFree && Number(type.overLimitFee) > 0 ? `${Number(type.freePerYear) > 0 ? ' · ' : ''}${money(type.overLimitFee)} beyond that` : ''}
            {type.maxItems ? ` · up to ${type.maxItems} items` : ''}
          </Text>
        </View>
      )}


      <View style={styles.spacer4} />
      <FieldLabel>Items for collection</FieldLabel>
      {/* Column headings, so the number box says what it is (11 November:
          "Please add a Quantity heading above the quantity number"). */}
      <View style={styles.itemHeadRow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={[styles.itemHead, styles.fill]}>Item</Text>
        <Text style={[styles.itemHead, styles.hspacerPx64]}>Qty</Text>
        {items.length > 1 && <View style={styles.removeSpace} />}
      </View>
      {items.map((it, i) => (
        <View key={i} style={styles.itemRow}>
          {/* One caption ("Items for collection") sits above a repeating pair of
              boxes, so the name has to carry the row number as well, or every
              row announces identically. */}
          {itemField ? (
            <View style={styles.fill}>
              <Select title={`Item ${i + 1}`} label={`Item ${i + 1}`} value={it.description || null}
                options={[...itemField.options, ...(it.description && !itemField.options.includes(it.description) ? [it.description] : [])].map((o) => ({ value: o, label: o }))}
                onChange={(v) => setItem(i, { description: v || '' })} placeholder={`Choose item ${i + 1}`} />
            </View>
          ) : (
            <TextInput accessibilityLabel={`Item ${i + 1} description`} value={it.description} onChangeText={(v) => setItem(i, { description: v })} placeholder={`Item ${i + 1} (e.g. sofa)`} placeholderTextColor={colors.textDim} style={[styles.input, styles.fill]} />
          )}
          <TextInput accessibilityLabel={`Item ${i + 1} quantity`} value={it.quantity} onChangeText={(v) => setItem(i, { quantity: v.replace(/[^0-9]/g, '') })} placeholder="Qty" placeholderTextColor={colors.textDim} keyboardType="numeric" style={[styles.input, styles.hspacerPx64]} />
          {items.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel={`Remove item ${i + 1}`} onPress={() => removeItem(i)} style={styles.remove}><Ionicons name="close" size={18} color={colors.danger} /></Pressable>}
        </View>
      ))}
      {(!type?.maxItems || items.length < type.maxItems) && (
        <Pressable accessibilityRole="button" onPress={addItem} style={styles.addItem}><Ionicons name="add" size={16} color={colors.brand} /><Text style={styles.addItemText}>Add another item</Text></Pressable>
      )}

      {otherFields.length > 0 && (
        <>
          <View style={styles.spacer4} />
          <Text style={styles.moreHead}>Collection details</Text>
          {otherFields.map((f) => (
            <View key={f.fieldKey} style={styles.top3}>
              <FieldLabel required={f.isRequired}>{f.label}</FieldLabel>
              {/* A date field gets a calendar and a checkbox gets a tick box. They
                  used to fall through to a plain text box, so a resident had to
                  guess the date format staff expected — the same defect already
                  fixed in the two lodgement wizards, fixed the same way. */}
              {f.fieldType === 'select' ? (
                <Select value={intake[f.fieldKey] || null} options={f.options.map((o) => ({ value: o, label: o }))} onChange={(v) => setIntakeVal(f.fieldKey, v)} placeholder="Choose…" />
              ) : f.fieldType === 'date' ? (
                <DateField value={intake[f.fieldKey] || null} onChange={(v) => setIntakeVal(f.fieldKey, v)} placeholder="Choose a date" allowPast />
              ) : f.fieldType === 'checkbox' ? (
                <CheckRow label={f.helpText || f.label} value={intake[f.fieldKey] === 'Yes'} onChange={(v) => setIntakeVal(f.fieldKey, v ? 'Yes' : '')} />
              ) : (
                // The council configures these questions, so the caption is
                // `f.label` and so is the accessible name.
                <TextInput accessibilityLabel={f.label} value={intake[f.fieldKey] || ''} onChangeText={(v) => setIntakeVal(f.fieldKey, v)} placeholder={f.helpText || ''} placeholderTextColor={colors.textDim}
                  multiline={f.fieldType === 'textarea'}
                  keyboardType={f.fieldType === 'number' ? 'numeric' : f.fieldType === 'phone' ? 'phone-pad' : 'default'}
                  style={f.fieldType === 'textarea' ? styles.textarea : styles.input} />
              )}
            </View>
          ))}
        </>
      )}

      {(type?.iwasteless || iwasteless) && (
        <View style={styles.top4}>
          <CheckRow label="List these items on the free iWasteless reuse noticeboard so a neighbour can take them before collection" value={iwasteless} onChange={setIwasteless} />
          {/* Said BEFORE the box is ticked as well as after. Somebody deciding
              whether to tick it needs to know what ticking it discloses; the
              full preview below is confirmation, not the first warning. */}
          {!iwasteless && (
            /* The same consequence as the noticeboard's own notice, so it is
               drawn by the same control. This one used styles.hintTight, the
               colour and weight of a field hint: a sentence about what
               strangers will see cannot be quieter than the instructions for
               filling in a box. */
            <PrivacyNote>Listing shows the collection address and the items to every resident signed in to the app. Your notes for the crew are never shown. You will see exactly what is published before you book.</PrivacyNote>
          )}
        </View>
      )}

      {/* The photo. A reuse listing without a picture is close to useless — a
          neighbour decides whether to come and get a bookcase by looking at it —
          so the picker sits right under the opt-in, and the crew get the benefit
          of it on ordinary bookings too. */}
      {/* Notes, directly above the photos (11 November, Changes for Claude v1). */}
      <View style={styles.spacer4} />
      <FieldLabel>Notes (optional)</FieldLabel>
      <TextInput accessibilityLabel="Notes for the crew (optional)" value={description} onChangeText={setDescription} placeholder="Anything the crew should know (never shown on the noticeboard)" placeholderTextColor={colors.textDim} multiline style={styles.textarea} />

      <View style={styles.spacer4} />
      <FieldLabel>{(photos.length + existingPhotos.length) ? `Photos of the items (${photos.length + existingPhotos.length} of ${MAX_WASTE_PHOTOS})` : `Photos of the items ${iwasteless ? '' : '(optional)'}`}</FieldLabel>
      <Text style={styles.hint}>{iwasteless ? 'Neighbours are far more likely to claim an item they can see.' : 'Helps the crew know what they are collecting.'} One for each item is ideal, up to {MAX_WASTE_PHOTOS}.</Text>
      <View style={styles.spacer2} />
      {existingPhotos.map((uri, i) => (
        <View key={`old-${i}`} style={styles.photoRow}>
          <Image source={{ uri }} style={styles.thumb} resizeMode="cover" />
          <Text style={styles.photoLabel}>Photo {i + 1} (already on your booking)</Text>
        </View>
      ))}
      {photos.map((ph, i) => (
        <View key={`new-${i}-${ph.filename || ''}`} style={styles.photoRow}>
          <Image source={{ uri: ph.uri }} style={styles.thumb} resizeMode="cover" />
          <View style={styles.fill}>
            <Text style={styles.photoLabel}>Photo {existingPhotos.length + i + 1}</Text>
            <Button title="Remove" variant="ghost" accessibilityLabel={`Remove photo ${existingPhotos.length + i + 1}`}
              onPress={() => { setPhotos((prev) => prev.filter((_, at) => at !== i)); setPhotoNote(null); }} />
          </View>
        </View>
      ))}
      {photos.length < room ? (
        <PhotoChooser compact={photos.length + existingPhotos.length > 0} multiple={room - photos.length} {...takeOrChoose} />
      ) : (
        <Text style={styles.hint}>That is the most one booking can hold.</Text>
      )}
      {/* Unconditional, like every Banner in this app. */}
      <View style={styles.spacer2} />
      <Banner kind="info">{photoNote}</Banner>

      {/* The disclosure sits LAST, immediately above the buttons that publish it.
          It is placed after the photo picker on purpose: the photo is part of
          what gets published, so a preview drawn above it would be describing a
          listing the resident had not finished assembling. */}
      {iwasteless && (
        <NoticeboardDisclosure
          address={publishedAddress(propertyId, properties, locationText)}
          description={publishedDescription(description, items)}
          date={date}
          hasPhoto={photos.length + existingPhotos.length > 0}
          fromProperty={!!propertyId}
        />
      )}

      {!editId && (
        <Button title="Save as draft" variant="ghost" busy={busy === 'draft'} onPress={() => save(true)} style={styles.top4} />
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  allowance: { color: colors.textDim, fontSize: fs(13), lineHeight: 19, marginTop: spacing(2), marginBottom: spacing(1) },
  typeInfo: { marginTop: spacing(2) },
  desc: { color: colors.textDim, fontSize: fs(13), lineHeight: 19 },
  entitle: { color: colors.brand, fontSize: fs(12.5), fontWeight: '600', marginTop: 3 },
  hint: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginBottom: spacing(2) },
  hintTight: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  /* The disclosure block. Amber rather than the brand teal, and outlined rather
     than a plain card, because it is the one thing on this form that is telling
     the resident something instead of asking them for something. It uses the
     shared `tint.orange` pair, whose foreground is already measured against both
     its own tile and the page behind it at 4.5:1 — see theme.ts. */
  discloseCard: { marginTop: spacing(4), backgroundColor: tint.orange.bg, borderRadius: radius.sm, borderWidth: 1, borderColor: tint.orange.fg, padding: spacing(4) },
  discloseHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  discloseTitle: { color: tint.orange.fg, fontWeight: '700', fontSize: fs(13.5) },
  discloseLead: { color: colors.text, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  discloseRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: spacing(3) },
  discloseValue: { flex: 1, color: colors.text, fontSize: fs(14), fontWeight: '600', lineHeight: 20 },
  discloseNote: { color: colors.text, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(3) },
  chosen: { color: colors.brand, fontWeight: '700', fontSize: fs(13), marginTop: spacing(2) },
  propWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing(2) },
  propChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brand, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.white, maxWidth: '100%' },
  propChipOn: { backgroundColor: colors.brand },
  propText: { color: colors.brand, fontWeight: '600', fontSize: fs(12), flexShrink: 1 },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13, fontSize: fs(16), color: colors.text },
  textarea: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 12, fontSize: fs(16), color: colors.text, minHeight: 84, textAlignVertical: 'top' },
  itemRow: { flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: spacing(2) },
  itemHeadRow: { flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: spacing(1) },
  itemHead: { color: colors.textDim, fontWeight: '700', fontSize: fs(12) },
  removeSpace: { width: 36 },
  remove: { width: 36, height: 36, borderRadius: radius.sm, backgroundColor: colors.dangerBg, alignItems: 'center', justifyContent: 'center' },
  addItem: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6 },
  addItemText: { color: colors.brand, fontWeight: '600', fontSize: fs(13) },
  moreHead: { color: colors.brand, fontWeight: '700', fontSize: fs(12), textTransform: 'uppercase', letterSpacing: 0.5 },
  preview: { width: '100%', height: 180, borderRadius: radius.sm, backgroundColor: colors.line },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing(3), marginBottom: spacing(3) },
  thumb: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: colors.line },
  photoLabel: { color: colors.text, fontSize: fs(14), fontWeight: '600' },
  // Calendar
  calWrap: { backgroundColor: colors.white, borderRadius: radius.sm, padding: spacing(2), borderWidth: 1, borderColor: colors.line },
  calHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing(2), paddingVertical: spacing(2) },
  calTitle: { fontWeight: '700', color: colors.brand, fontSize: fs(15) },
  calLegend: { color: colors.textDim, fontSize: fs(11.5), lineHeight: 16, paddingHorizontal: spacing(2), paddingTop: spacing(2) },
  dowRow: { flexDirection: 'row' },
  dowText: { flex: 1, textAlign: 'center', color: colors.textDim, fontSize: fs(11), fontWeight: '700', paddingVertical: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  cellSel: { backgroundColor: colors.brand },
  dayText: { color: colors.text, fontSize: fs(14) },
  dayTextOff: { color: colors.textDim },
  dayTextSel: { color: colors.onBrand, fontWeight: '800' },
  openDot: { width: 5, height: 5, borderRadius: 3, marginTop: 2, backgroundColor: tint.green.fg },
  /* moved from inline styles (Styling R3) */
  pressTallCentredMiddle: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  rowGap: { flexDirection: 'row', gap: 10 },
  fill: { flex: 1 },
  flex1_4: { flex: 1.4 },
  bottom3: { marginBottom: spacing(3) },
  spacer4: { height: spacing(4) },
  onBrand: { color: colors.onBrand },
  danger: { color: colors.danger },
  top2: { marginTop: spacing(2) },
  invalid: { borderColor: colors.danger },
  hspacerPx64: { width: 64 },
  spacer3: { height: spacing(3) },
  top3: { marginTop: spacing(3) },
  top4: { marginTop: spacing(4) },
  spacer2: { height: spacing(2) },
}));
