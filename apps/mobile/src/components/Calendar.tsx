import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, tint, makeStyles, fs } from '../theme';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayStr = () => ymd(new Date());

/**
 * A dependency-free month calendar. `markers` colours days that have bookings
 * (key = 'YYYY-MM-DD'); `selected` highlights the chosen day. Past days are
 * dimmed and (by default) not selectable.
 *
 * `dots` is the richer version of the same idea, added for the bin calendar:
 * several coloured marks on one day, each with the words that go with it. The
 * words are not decoration. A bin calendar that says which bin ONLY by the
 * colour of a four-pixel dot is unusable by a resident who cannot tell red from
 * green (WCAG 1.4.1) and silent to a screen reader, so every dot carries its
 * label into the day's accessible name. `markers` is untouched: the waste
 * booking and venue calendars still use it.
 */
export type CalendarDot = { colour: string; label: string };

export function Calendar({
  month, onMonthChange, selected, onSelect, markers, dots, allowPast = false, yearStep = false,
}: {
  month: { y: number; m: number };
  onMonthChange: (m: { y: number; m: number }) => void;
  selected?: string | null;
  onSelect?: (date: string) => void;
  markers?: Record<string, number>;
  dots?: Record<string, CalendarDot[]>;
  allowPast?: boolean;
  /** Offer a year back and a year forward as well as a month, for a date that
   *  can be years away (an expiry date, a date of birth). */
  yearStep?: boolean;
}) {
  const styles = useStyles();
  const first = new Date(month.y, month.m, 1);
  const startDow = first.getDay();
  const daysIn = new Date(month.y, month.m + 1, 0).getDate();
  const today = todayStr();

  const cells: Array<{ day: number; date: string } | null> = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysIn; d++) cells.push({ day: d, date: `${month.y}-${String(month.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` });
  while (cells.length % 7 !== 0) cells.push(null);

  const step = (delta: number) => {
    const t = month.y * 12 + month.m + delta;
    onMonthChange({ y: Math.floor(t / 12), m: ((t % 12) + 12) % 12 });
  };

  /* JUMP TO A YEAR (crm-2026-11-05c). With only arrows, a date of birth meant
     tapping back through decades a month or a year at a time ("scroll forever"
     on an iPhone). When the calendar is for a far-off date, the month and year
     in the header are a button: tap it, pick the year from a grid, then the
     month, and you are on the right page in two taps. */
  const [mode, setMode] = useState<'days' | 'years' | 'months'>('days');
  const yearsRef = React.useRef<any>(null);
  const thisYear = new Date().getFullYear();
  const years: number[] = [];
  /* Earliest first, like every other calendar (13 November resident testing:
     the grid ran 2036, 2035, 2034 and read backwards). A calendar that cannot
     choose a past date does not offer past years at all. */
  for (let y = allowPast ? 1900 : thisYear; y <= thisYear + 30; y++) years.push(y);

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        {/* An icon-only control takes its accessible name from whatever the icon
            font renders — here a private-use codepoint, which announces as
            nothing or as garbage. axe passes it, because the name is not empty.
            Every icon-only control in this app is named explicitly. */}
        {/* A real 44 by 44 box. hitSlop is ignored by react-native-web's Pressable,
            so these arrows were the size of the chevron - under the 24px floor
            WCAG 2.5.8 sets, on the control used to page a calendar. */}
        <View style={styles.boxRow}>
          {yearStep && <Pressable accessibilityRole="button" accessibilityLabel="Previous year" style={({ pressed }) => [styles.pressTallCentredMiddle, pressed && styles.pressedFade]} onPress={() => step(-12)}><Ionicons name="play-back" size={18} color={colors.brand} /></Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel="Previous month" style={({ pressed }) => [styles.pressTallCentredMiddle, pressed && styles.pressedFade]} onPress={() => step(-1)}><Ionicons name="chevron-back" size={22} color={colors.brand} /></Pressable>
        </View>
        {yearStep ? (
          <Pressable accessibilityRole="button" aria-expanded={mode !== 'days'}
            accessibilityLabel={mode === 'days' ? `${MONTHS[month.m]} ${month.y}, choose a different month or year` : 'Back to the days'}
            onPress={() => setMode((m) => (m === 'days' ? 'years' : 'days'))} style={({ pressed }) => [styles.titleBtn, pressed && styles.pressedFade]}>
            <Text style={styles.title}>{MONTHS[month.m]} {month.y}</Text>
            <Ionicons name={mode === 'days' ? 'caret-down' : 'caret-up'} size={14} color={colors.brand} />
          </Pressable>
        ) : <Text accessibilityRole="header" aria-level={2} style={styles.title}>{MONTHS[month.m]} {month.y}</Text>}
        <View style={styles.boxRow}>
          <Pressable accessibilityRole="button" accessibilityLabel="Next month" style={({ pressed }) => [styles.pressTallCentredMiddle, pressed && styles.pressedFade]} onPress={() => step(1)}><Ionicons name="chevron-forward" size={22} color={colors.brand} /></Pressable>
          {yearStep && <Pressable accessibilityRole="button" accessibilityLabel="Next year" style={({ pressed }) => [styles.pressTallCentredMiddle, pressed && styles.pressedFade]} onPress={() => step(12)}><Ionicons name="play-forward" size={18} color={colors.brand} /></Pressable>}
        </View>
      </View>
      {mode === 'years' && (
        <ScrollView ref={yearsRef} style={styles.scroll} nestedScrollEnabled
          onLayout={() => { const row = Math.floor(years.indexOf(month.y) / 4); yearsRef.current?.scrollTo?.({ y: Math.max(0, row * 48 - 96), animated: false }); }}>
          <View style={styles.pickGrid} accessibilityRole="radiogroup" accessibilityLabel="Choose a year">
            {years.map((y) => (
              <Pressable key={y} accessibilityRole="radio" aria-checked={y === month.y} accessibilityLabel={String(y)}
                onPress={() => { onMonthChange({ y, m: month.m }); setMode('months'); }}
                style={({ pressed }) => [styles.pickCell, styles.pickYear, y === month.y && styles.cellSel, pressed && styles.pressedFade]}>
                <Text style={[styles.dayText, y === month.y && styles.onBrandBold]}>{y}</Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}
      {mode === 'months' && (
        <View style={styles.pickGrid} accessibilityRole="radiogroup" accessibilityLabel={`Choose a month in ${month.y}`}>
          {MONTHS.map((name, m) => (
            <Pressable key={name} accessibilityRole="radio" aria-checked={m === month.m} accessibilityLabel={`${name} ${month.y}`}
              onPress={() => { onMonthChange({ y: month.y, m }); setMode('days'); }}
              style={({ pressed }) => [styles.pickCell, styles.pickMonth, m === month.m && styles.cellSel, pressed && styles.pressedFade]}>
              <Text style={[styles.dayText, m === month.m && styles.onBrandBold]}>{name.slice(0, 3)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {mode === 'days' && <>
      <View style={styles.dowRow}>{DOW.map((d, i) => <Text key={i} style={styles.dowText}>{d}</Text>)}</View>
      {/* One day can be chosen, so the grid is a named group of radios rather
          than 31 buttons that each announce a date. `radio` is also one of the
          few roles React Native Web keeps in the tab order. */}
      <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel={`Choose a date in ${MONTHS[month.m]} ${month.y}`}>
        {cells.map((c, i) => {
          if (!c) return <View key={i} style={styles.cell} />;
          const past = !allowPast && c.date < today;
          const isSel = selected === c.date;
          const isToday = c.date === today;
          const booked = (markers?.[c.date] || 0) > 0;
          const marks = dots?.[c.date] ?? [];
          const off = past || !onSelect;
          const bare = new Date(c.date + 'T00:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
          // The colours said out loud, because a dot is not a sentence.
          const dayName = marks.length ? `${bare}, ${marks.map((m) => m.label).join(', ')}` : bare;
          return (
            <Pressable accessibilityRole="radio" key={i} disabled={off} onPress={() => onSelect?.(c.date)}
              // Named and stated, so the date is announced as a date rather than
              // as a bare number, and an unavailable one says so instead of just
              // looking faint.
              //
              // The chosen day was drawn as a purple square and nothing else:
              // colour alone (WCAG 1.4.1), and `accessibilityState.selected` is
              // not mapped by React Native Web 0.19, so the tree carried no
              // selection either (WCAG 4.1.2). aria-checked is the state that
              // goes with the radio role and is what the web build reads.
              //
              // ---- A day that cannot be chosen has to SAY so ---------------
              // Being unavailable was declared in two ways and neither of them
              // was something to rely on. `accessibilityState.disabled` reaches
              // nothing at all on the web build, and the `disabled` prop below
              // works only because react-native-web happens to turn a
              // Pressable's `disabled` into aria-disabled and a tabindex of -1
              // — an implementation detail of a library version, holding up a
              // WCAG 4.1.2 obligation for up to thirty cells a month. So the
              // state is written out here as well, in the same hand as every
              // other state in this app, and the NAME says it too, because
              // "drawn fainter" is not a thing a screen reader can see.
              //
              // ---- WHICH OF THESE THREE ACTUALLY LANDS ---------------------
              // Measured in the built DOM, not read off this file: the attribute
              // on a past day comes from the `disabled` prop above.
              // react-native-web's Pressable renders its View with the caller's
              // props spread FIRST and then `'aria-disabled': disabled` written
              // over the top, so the hand-written line below is overwritten and
              // reaches nothing — it happens to carry the same value here, which
              // is why this cell is correct and the waste-booking calendar's was
              // not. If a cell ever has to be stated as unavailable while
              // STAYING pressable, `disabled` cannot be used and the state has
              // to go on `accessibilityDisabled`; NewWasteBookingScreen.tsx sets
              // out the whole mechanism.
              accessibilityLabel={off ? `${dayName}, not available` : dayName}
              accessibilityState={{ disabled: off, selected: isSel, checked: isSel }}
              aria-checked={isSel}
              aria-disabled={off ? true : undefined}
              tabIndex={off ? -1 : 0}
              style={({ pressed }) => [styles.cell, isSel && styles.cellSel, isToday && !isSel && styles.cellToday, pressed && styles.pressedFade]}>
              <Text style={[styles.dayText, past && styles.disabledText, isSel && styles.onBrandBold]}>{c.day}</Text>
              {booked && <View style={[styles.dot, { backgroundColor: isSel ? colors.onBrand : tint.blue.fg }]} />}
              {marks.length > 0 && (
                <View style={styles.dotRow}>
                  {marks.slice(0, 4).map((m, k) => (
                    /* A hairline border so a pale lid (yellow recycling) is still
                       a mark on white, and so a dot on the selected day's filled
                       square does not disappear into it. */
                    <View key={k} style={[styles.dot, styles.dotBin, { backgroundColor: m.colour }]} />
                  ))}
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
      </>}
    </View>
  );
}

/* =============================================================================
 * A DATE YOU CAN TYPE.
 *
 * This was a button that dropped a calendar down, and there was no way to type
 * a date at all. That is wrong twice over:
 *
 *   1. TYPING IS FASTER for anybody who knows the date, and much faster for a
 *      date that is years away from this month. A date of birth through a
 *      month calendar is dozens of taps on the back arrow.
 *   2. THE CALENDAR REFUSED THE PAST by default, so a resident being asked for
 *      their DATE OF BIRTH, or for the date on a document the council wants to
 *      see, could not enter one by any means. Every day before today was
 *      disabled and there was nothing else to use.
 *
 * So the control is now a text box with the calendar beside it, and both reach
 * the same value:
 *
 *   • it accepts the shapes a person actually types, day first, which is what
 *     an Australian writes: 27/10/2026, 27-10-2026, 27.10.26, 27102026,
 *     27 Oct 2026, 27 October 2026, and ISO 2026-10-27 because that is what
 *     somebody copying out of a spreadsheet pastes;
 *   • it NEVER rolls a wrong date over. "31/02/2026" is refused rather than
 *     quietly becoming 3 March, which is the fault a date box must not have:
 *     the resident sees a date they did not type and does not look again;
 *   • the same rule applies to what is typed as to what is clicked, so a field
 *     that will not take a past date says so when one is typed rather than
 *     accepting through the keyboard what it refuses through the calendar;
 *   • what cannot be read is KEPT ON SCREEN with a sentence saying what is
 *     wanted. Clearing the box because it could not be understood loses what
 *     somebody typed and tells them nothing.
 *
 * The box shows the full date ("Tue 27 Oct 2026") when it is not being edited,
 * and the raw text while it is, so the display never fights the typing.
 * ===========================================================================*/

const MONTH_WORDS: Record<string, number> = {};
MONTHS.forEach((m, i) => { MONTH_WORDS[m.toLowerCase()] = i; MONTH_WORDS[m.toLowerCase().slice(0, 3)] = i; });
MONTH_WORDS['sept'] = 8;

/** A real calendar date, or null. Never rolls an impossible one over. */
function makeDate(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Two digits are this century up to 69 and the last one after it, which is the
 *  rule every other system uses and the one that reads a birth year correctly. */
const fullYear = (y: number) => (y >= 100 ? y : y <= 69 ? 2000 + y : 1900 + y);

/** Read what a person typed. Returns a YYYY-MM-DD string, or null. */
export function parseTypedDate(text: string): string | null {
  const t = String(text || '').trim().replace(/([-/.])\1+/g, '$1').replace(/\s+/g, ' ');
  if (!t) return null;
  // ISO first: unambiguous, and what a paste from a spreadsheet looks like.
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
  // Day first with a separator: 27/10/2026, 27-10-26, 7.3.2026
  m = /^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2,4})$/.exec(t);
  if (m) return makeDate(fullYear(Number(m[3])), Number(m[2]), Number(m[1]));
  // Day and a month in words: 27 Oct 2026, 27 October 26, 27Oct2026
  m = /^(\d{1,2})\s*[-/.\s]?\s*([A-Za-z]{3,9})\.?\s*[-/.,\s]?\s*(\d{2,4})$/.exec(t);
  if (m) {
    const mon = MONTH_WORDS[m[2].toLowerCase()];
    if (mon === undefined) return null;
    return makeDate(fullYear(Number(m[3])), mon + 1, Number(m[1]));
  }
  // All digits, no separators at all: 27102026 or 271026
  m = /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(t);
  if (m) return makeDate(fullYear(Number(m[3])), Number(m[2]), Number(m[1]));
  return null;
}

export function DateField({ value, onChange, placeholder = 'Choose a date', label, allowPast = false }: {
  value?: string | null;
  onChange: (date: string) => void;
  placeholder?: string;
  label?: string;
  /** Whether a date before today may be chosen. A date of birth or the date on
   *  a document is historical; a booking is not. The typed box and the calendar
   *  are held to the same answer. */
  allowPast?: boolean;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const init = value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00') : new Date();
  const [month, setMonth] = useState({ y: init.getFullYear(), m: init.getMonth() });
  const name = label || placeholder;

  // The box follows the value when somebody is NOT typing in it, so a date
  // chosen on the calendar (or set by the screen) shows up written out.
  useEffect(() => { if (!typing) setText(value ? niceDate(value) : ''); }, [value, typing]);
  // A value that arrives after the first draw (a saved draft loading) opens the
  // calendar on ITS month, not on this one.
  useEffect(() => {
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) { const d = new Date(value + 'T00:00:00'); setMonth({ y: d.getFullYear(), m: d.getMonth() }); }
  }, [value]);

  const accept = (raw: string, onBlur: boolean) => {
    const t = raw.trim();
    if (!t) { setProblem(''); if (value) onChange(''); return; }
    const parsed = parseTypedDate(t);
    if (!parsed) { if (onBlur) setProblem('Type a date like 27/10/2026, or use the calendar.'); return; }
    if (!allowPast && parsed < todayStr()) {
      setProblem('That date has already passed. Choose today or later.');
      return;
    }
    setProblem('');
    const d = new Date(parsed + 'T00:00:00');
    setMonth({ y: d.getFullYear(), m: d.getMonth() });
    if (parsed !== value) onChange(parsed);
  };

  return (
    <View>
      <View style={[styles.field, open && styles.fieldOpen, !!problem && styles.fieldBad]}>
        <TextInput
          style={styles.fieldInput}
          value={text}
          placeholder={placeholder}
          placeholderTextColor={colors.textDim}
          accessibilityLabel={name}
          aria-label={name}
          autoCapitalize="none"
          autoCorrect={false}
          // Digits, and the slashes put in for you: on a phone this opens the
          // number pad, which has no slash key, so typing 27102026 reads as
          // 27/10/2026 as it goes. Deleting is left alone, so a slash can be
          // rubbed out like any other character.
          keyboardType="number-pad"
          inputMode="numeric"
          onFocus={() => { setTyping(true); setText(value ? dmy(value) : ''); setProblem(''); }}
          onChangeText={(raw) => {
            /* 26 November testing: a slash typed straight after one put in
               for you is the same slash, not a second one ("06//04/2013"). */
            const r1 = raw.replace(/\/{2,}/g, '/');
            const v = r1.length > text.length && /^[\d/]+$/.test(r1) ? slashes(r1) : r1;
            setText(v); setProblem('');
            // Taken as soon as it is a WHOLE date, and not before: "1/1/20" is on
            // its way to 1/1/2026, and must not be read as 2020 and refused as
            // already passed while the resident is still typing.
            if (complete(v) && parseTypedDate(v)) accept(v, false);
          }}
          onBlur={() => { accept(text, true); setTyping(false); }}
          onSubmitEditing={() => accept(text, true)}
          returnKeyType="done"
        />
        {/* The calendar is the other way in, not the only way in. */}
        <Pressable accessibilityRole="button"
          accessibilityLabel={open ? `Close the calendar for ${name}` : `Open a calendar for ${name}`}
          aria-expanded={open}
          style={({ pressed }) => [styles.fieldIcon, pressed && styles.pressedFade]}
          onPress={() => { setOpen((o) => !o); setProblem(''); }}>
          <Ionicons name="calendar-outline" size={18} color={colors.brand} />
        </Pressable>
      </View>
      {/* Said in words, next to the box, not only by a red edge (WCAG 1.4.1),
          and announced rather than only drawn. */}
      {!!problem && <Text accessibilityRole="alert" style={styles.fieldProblem}>{problem}</Text>}
      {open && (
        <View style={styles.dropdown}>
          <Calendar month={month} onMonthChange={setMonth} selected={value} allowPast={allowPast} yearStep
            onSelect={(d) => { onChange(d); setText(niceDate(d)); setProblem(''); setOpen(false); }} />
        </View>
      )}
    </View>
  );
}

/** 27102026 as 27/10/2026, a digit at a time. Only text already in that
 *  shape is touched: a resident who types "1/1/2026" themselves keeps it. */
const OURS = /^(\d{0,2}|\d{2}\/\d{0,2}|\d{2}\/\d{2}\/\d{0,4})$/;
function slashes(raw: string): string {
  if (!OURS.test(raw)) return raw;
  const d = raw.replace(/\D/g, '').slice(0, 8);
  if (d.length < 2) return d;
  if (d.length === 2) return d + '/';
  if (d.length === 3) return `${d.slice(0, 2)}/${d.slice(2)}`;
  if (d.length === 4) return `${d.slice(0, 2)}/${d.slice(2)}/`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}
/** A date typed all the way to its year (or pasted as ISO). */
const complete = (t: string) => /\d{4}\s*$/.test(t.trim()) || /^\d{4}[-/.]\d{1,2}[-/.]\d{2}$/.test(t.trim());
/** YYYY-MM-DD as DD/MM/YYYY, the way an Australian types it back. */
const dmy = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : d);

/* ONE FORMAT EVERYWHERE (crm-2026-11-05c). The box showed the date through
   toLocaleDateString, which each browser words its own way ("Tue 27 Oct 2026"
   in one, "Tue, 27 Oct 2026" or a different order in another), while typing
   used DD/MM/YYYY. Now it is DD/MM/YYYY whether it is being typed, chosen on
   the calendar or just shown, on every phone and every browser. */
const niceDate = (d: string) => dmy(d);

const useStyles = makeStyles(() => ({
  wrap: { backgroundColor: colors.white, borderRadius: radius.sm, padding: spacing(2) },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing(2), paddingVertical: spacing(2) },
  title: { fontWeight: '700', color: colors.brand, fontSize: fs(15) },
  titleBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 8, borderRadius: radius.sm },
  pickGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  pickCell: { width: '25%', alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  /* minHeight, not height, so a year or month label at 200% text size grows
     the cell rather than being clipped by it (Styling R4). */
  pickYear: { minHeight: 48 },
  pickMonth: { minHeight: 56 },
  dowRow: { flexDirection: 'row' },
  dowText: { flex: 1, textAlign: 'center', color: colors.textDim, fontSize: fs(11), fontWeight: '700', paddingVertical: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  cellSel: { backgroundColor: colors.brand },
  cellToday: { borderWidth: 1, borderColor: colors.brandLight },
  dayText: { color: colors.text, fontSize: fs(14) },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  dotRow: { flexDirection: 'row', gap: 3, marginTop: 1 },
  dotBin: { width: 6, height: 6, borderRadius: 3, borderWidth: 0.5, borderColor: 'rgba(0,0,0,0.35)' },
  field: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 13 },
  fieldOpen: { borderColor: colors.brand },
  fieldText: { fontSize: fs(16), color: colors.text },
  /* A real text box inside the field row. 16px because anything smaller makes
     iOS Safari zoom the page the moment it is focused. */
  fieldInput: { flex: 1, fontSize: fs(16), color: colors.text, paddingVertical: 0, minHeight: 24 },
  fieldIcon: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  fieldBad: { borderColor: colors.danger },
  fieldProblem: { color: colors.danger, fontSize: fs(13), marginTop: 4 },
  dropdown: { borderWidth: 1, borderColor: colors.brand, borderRadius: radius.sm, marginTop: 6, overflow: 'hidden' },
  /* moved from inline styles (Styling R3) */
  boxRow: { flexDirection: 'row' },
  pressTallCentredMiddle: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  scroll: { maxHeight: 264 },
  onBrandBold: { color: colors.onBrand, fontWeight: '800' },
  disabledText: { color: colors.disabledText },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
}));
