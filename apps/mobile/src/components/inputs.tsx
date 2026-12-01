import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, type, components, makeStyles, fs } from '../theme';

/** A type-ahead field: type to filter a list of options and pick one (or keep the
 *  typed text). Suggestions expand inline directly beneath the field. */
export function TypeAhead({ value, onChange, options, placeholder = 'Type to search…', label, disabled }: {
  value?: string | null;
  onChange: (value: string | null) => void;
  options: string[];
  placeholder?: string;
  /** The field's name, for the accessible name of the box. See the note below. */
  label?: string;
  /** Read-only: the box cannot be typed in and its buttons do nothing. */
  disabled?: boolean;
}) {
  const styles = useStyles();
  const [text, setText] = useState(value || '');
  const [open, setOpen] = useState(false);
  useEffect(() => { setText(value || ''); }, [value]);
  const matches = options.filter((o) => !text.trim() || o.toLowerCase().includes(text.trim().toLowerCase())).slice(0, 8);
  // The caption above this box is a <FieldLabel>, which renders a <Text> and
  // therefore a <div>: React Native Web has no way to associate it with the
  // input, so the box announced as "edit, blank" (WCAG 4.1.2 / 3.3.2, Level A).
  // The placeholder is the fallback rather than the answer, because a
  // placeholder disappears the moment anything is typed.
  const name = label || placeholder;
  return (
    <View>
      <View style={[styles.select, open && styles.selectOpen, disabled && styles.off]}>
        <TextInput
          value={text}
          editable={!disabled}
          accessibilityState={{ disabled: !!disabled }}
          aria-disabled={disabled ? true : undefined}
          onChangeText={(t) => { setText(t); onChange(t || null); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder={placeholder} placeholderTextColor={colors.textDim}
          accessibilityLabel={name}
          // The suggestion list opens and closes underneath this box, and
          // nothing said so: open or closed was carried by a border colour.
          aria-expanded={open && matches.length > 0}
          style={styles.taInput}
        />
        {text ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear this field" disabled={!!disabled} accessibilityState={{ disabled: !!disabled }} aria-disabled={disabled ? true : undefined}
            style={({ pressed }) => [styles.clearBtn, pressed && styles.pressedFade]} hitSlop={8} onPress={() => { setText(''); onChange(null); setOpen(false); }}><Ionicons name="close" size={18} color={colors.textDim} /></Pressable>
        ) : (
          /* The arrow opens the list too (the November testing list): it is
             where most people tap, and it used to be a picture that did
             nothing. */
          <Pressable accessibilityRole="button" accessibilityLabel={`Show the ${name} choices`} aria-expanded={open} hitSlop={8}
            disabled={!!disabled} accessibilityState={{ disabled: !!disabled, expanded: open }} aria-disabled={disabled ? true : undefined}
            style={({ pressed }) => [styles.clearBtn, pressed && styles.pressedFade]}
            onPress={() => setOpen((o) => !o)}>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={20} color={colors.brand} />
          </Pressable>
        )}
      </View>
      {open && matches.length > 0 && (
        <View style={styles.menu} accessibilityRole="radiogroup" accessibilityLabel={name}>
          <ScrollView style={styles.scroll} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {matches.map((o) => (
              <Pressable accessibilityRole="radio" accessibilityLabel={o} aria-checked={o === value} key={o} onPress={() => { setText(o); onChange(o); setOpen(false); }} style={({ pressed }) => [styles.option, pressed && styles.pressed]}>
                <Text style={styles.optionText}>{o}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

/** A dropdown select styled like the iConcierge "Miss ▾" title field. The options
 *  expand INLINE directly beneath the field (like a native <select>), so the list
 *  appears right where you tapped — not floating in the middle or docked far away
 *  at the bottom of the screen. */
export function Select({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  title,
  label,
  searchAfter = 8,
  searchPlaceholder = 'Search…',
  disabled,
}: {
  value?: string | null;
  options: { value: string; label: string }[];
  onChange: (value: string | null) => void;
  placeholder?: string;
  /** The field's name. Used as the accessible name of the trigger. */
  title?: string;
  /** Same thing, spelled the way the other inputs here spell it. */
  label?: string;
  /**
   * Draw a filter box once there are more than this many options.
   *
   * ---- WHY THIS EXISTS, AND WHY IT IS A THRESHOLD AND NOT A FLAG ------------
   * This control is a scrolling radio list, which is right for the thirty-odd
   * places it is used and wrong for the one that matters most. A real council
   * runs seventy or more service-request types - the City of Perth publishes
   * that figure - and a resident looking for "overhanging branches" in
   * seventy radio buttons on a phone is scrolling a list they cannot read the
   * end of. The server has supported `?q=` on the type list for a long time;
   * nothing asked.
   *
   * A threshold rather than an opt-in because the alternative is thirty call
   * sites deciding, and the one that needed it was the one that did not have
   * it. Eight is about where a list stops being glanceable on a phone and
   * starts being scrolled. Below it a search box is furniture.
   */
  searchAfter?: number;
  searchPlaceholder?: string;
  /** Shown but not changeable: the list does not open. */
  disabled?: boolean;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = options.find((o) => o.value === value);
  const searchable = options.length > searchAfter;
  /* Matched on a substring anywhere in the label, not a prefix. A resident
     looking for "overhanging branches" types "branch", and the type is called
     "Tree - Overhanging Branches": a prefix match finds nothing and the resident
     concludes the council does not take the report. */
  const shown = searchable && query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;
  // ---- What `title` is for now ---------------------------------------------
  // `title` used to be the header of a bottom sheet. When the options moved
  // inline the sheet went, the prop stayed, and nothing read it: the trigger's
  // accessible name became whatever value happened to be selected, so the title
  // dropdown on My Account (which carries no visible caption either) announced
  // as "Mr, button", and the other 34 announced as their current value with no
  // hint of which question they answered (WCAG 4.1.2, Level A). Naming the
  // trigger `field, value` keeps the value audible and says what it belongs to.
  //
  // aria-expanded is the other half: the list opens and closes directly beneath
  // this control, and the only thing that said which was the direction of a
  // chevron and a border colour, i.e. colour and shape alone.
  const name = label || title;
  return (
    <View>
      <Pressable accessibilityRole="button"
        accessibilityLabel={name ? `${name}, ${current?.label || placeholder}` : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={!!disabled}
        accessibilityState={{ disabled: !!disabled, expanded: open }}
        aria-disabled={disabled ? true : undefined}
        style={({ pressed }) => [styles.select, open && styles.selectOpen, disabled ? styles.off : pressed && styles.pressedFade]} onPress={() => { setOpen((o) => !o); setQuery(''); }}>
        {/* Two lines, not one. A single truncated line threw the value away
            at 200% zoom: "Pay the full balance — $1,234.56" became "Pay the
            full bala…" with no way to see the rest, i.e. the amount the
            resident is about to be charged (WCAG 1.4.4 Resize Text, AA). */}
        <Text style={[styles.selectText, !current && styles.textDim]} numberOfLines={2}>{current?.label || placeholder}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={20} color={colors.brand} />
      </Pressable>
      {open && (
        // A single-choice list, so the options are radios in a named group
        // rather than 35 buttons that each announce a word. `radio` is also one
        // of the handful of roles React Native Web keeps in the tab order,
        // which `option` is not, so this stays keyboard-reachable.
        <View style={styles.menu} accessibilityRole="radiogroup" accessibilityLabel={name}>
          {searchable && (
            /* Outside the ScrollView, so it stays put while the list moves under
               it. Inside, it would scroll away the moment a resident started
               reading the matches, which is the one time they need it. */
            <TextInput
              accessibilityLabel={name ? `Search ${name}` : 'Search the list'}
              value={query}
              onChangeText={setQuery}
              placeholder={searchPlaceholder}
              placeholderTextColor={colors.textDim}
              autoCorrect={false}
              style={styles.searchBox}
            />
          )}
          <ScrollView style={styles.optionScroll} nestedScrollEnabled bounces={false} keyboardShouldPersistTaps="handled">
            {options.length === 0 && <Text style={styles.emptyOpt}>Nothing to choose yet.</Text>}
            {/* Said rather than shown as an empty list. A resident who typed
                something with no matches has learned nothing from a blank box,
                and the useful next move is to widen the words rather than to
                conclude the council does not take the report. */}
            {options.length > 0 && shown.length === 0 && (
              <Text style={styles.emptyOpt}>Nothing matches “{query.trim()}”. Try fewer words, or a different one.</Text>
            )}
            {shown.map((o) => {
              const on = o.value === value;
              return (
                <Pressable accessibilityRole="radio"
                  key={o.value}
                  accessibilityLabel={o.label}
                  accessibilityState={{ checked: on }}
                  aria-checked={on}
                  style={({ pressed }) => [styles.option, (pressed || on) && styles.pressed]}
                  onPress={() => { onChange(on ? null : o.value); setOpen(false); setQuery(''); }}
                >
                  <Text style={[styles.optionText, on && styles.brandBold]}>{o.label}</Text>
                  {on && <Ionicons name="checkmark" size={20} color={colors.brand} />}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

/** A labelled checkbox row, purple when ticked (iConcierge style). */
export function CheckRow({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const styles = useStyles();
  return (
    // ---- Why this is a checkbox and says aria-checked -----------------------
    // It was `role="button"` with no state, so all twelve of these (including
    // "Receive email notifications" and "I am a Pensioner" on My Account, and
    // every checkbox intake field in both lodgement wizards) announced as a
    // button with a caption and nothing else. Whether the box was ticked was
    // carried by the fill colour of a 26px square: colour alone (WCAG 1.4.1),
    // and absent from the accessibility tree altogether (WCAG 4.1.2).
    // React Native Web 0.19 does not map accessibilityState, so aria-checked is
    // written out by hand, the same as the notification chips; accessibilityState
    // stays for the native builds.
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      aria-checked={value}
      disabled={!!disabled}
      aria-disabled={disabled ? true : undefined}
      style={({ pressed }) => [styles.checkRow, disabled ? styles.off : pressed && styles.pressedFade]}
      onPress={() => onChange(!value)}
    >
      <View style={[styles.box, value && styles.boxOn]}>
        {value && <Ionicons name="checkmark" size={16} color={colors.onBrand} />}
      </View>
      <Text style={styles.checkLabel}>{label}</Text>
    </Pressable>
  );
}

/** An outlined pill button (Change Password / Direct Debit / etc.). */
export function PillButton({ title, onPress, style, disabled, accessibilityLabel }: {
  title: string;
  onPress?: () => void;
  style?: any;
  disabled?: boolean;
  /** Only where the visible title is not a sentence on its own. Defaults to it. */
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel || title}
      disabled={!!disabled} accessibilityState={{ disabled: !!disabled }} aria-disabled={disabled ? true : undefined}
      onPress={disabled ? undefined : onPress} style={({ pressed }) => [styles.pillBtn, disabled ? styles.off : pressed && styles.pressed, style]}>
      <Text style={styles.pillBtnText}>{title}</Text>
    </Pressable>
  );
}

/**
 * The row of pill buttons that sits under a screen title.
 *
 * It exists because every screen used to hand-roll the same
 * `{ flexDirection: 'row', gap: 8 }` container, and a row without `flexWrap`
 * does not overflow visibly — it silently clips whatever does not fit off the
 * right edge of the screen. On a 402px phone that hid "View Draft Requests"
 * entirely: no scrollbar, no cut-off hint, just a button the resident could not
 * reach and had no way to know was there. Two screens had already added
 * flexWrap by hand after somebody noticed; the other nine had not, which is the
 * usual fate of a rule kept in eleven copies.
 *
 * So the container is the component, wrapping is not optional, and a screen
 * cannot accidentally get a pill row that hides its own buttons.
 * `db/residentmoduletest.js` fails the build if a screen hand-rolls one again.
 */
export function PillRow({ children, style }: { children: React.ReactNode; style?: any }) {
  const styles = useStyles();
  /* EQUAL COLUMNS (crm-2026-11-05c). The pills used to take the width of
     their own words and grow to fill the line, so "Direct Debit" and
     "Hardship Application" sat under "Change Password" and "Sign-in &
     Security" at different widths and nothing lined up. Each pill now sits in
     a cell half the row wide, so the shortcuts form a tidy grid: two across,
     and a lone last one across the whole row. */
  const items = React.Children.toArray(children).filter(Boolean);
  return <View style={[styles.pillRow, style]}>{items.map((c, i) => <View key={i} style={styles.pillCell}>{c}</View>)}</View>;
}

/* =============================================================================
 * The key a switch answers to.
 * =============================================================================
 * This app draws switches two ways, and they disagreed about the keyboard. The
 * thirteen custom ones are Pressables with `role="switch"`, and react-native-web
 * turns Enter into a press for them and does nothing at all with Space. The
 * twelve native ones are React Native `<Switch>`es, which render an
 * `<input type="checkbox" role="switch">`, and a checkbox answers to Space and
 * ignores Enter. Measured on Notification Settings, where both kinds sit on the
 * same screen: the key that worked on the last switch did nothing on the next.
 *
 * Both kinds are operable from the keyboard, so this is not a 2.1.1 failure; it
 * is 3.2.4 Consistent Identification (AA) at worst and plainly a nuisance in any
 * case. The ARIA switch pattern specifies Space, and every switch anybody has
 * met also answers to Enter, so the answer is that all of them take both.
 *
 * Each helper adds only the key its kind of control does NOT already handle, so
 * nothing is ever toggled twice by one press.
 * ========================================================================== */
function switchKeyHandler(want: 'Space' | 'Enter', toggle: () => void) {
  return (e: any) => {
    const key = e?.key ?? e?.nativeEvent?.key;
    const isSpace = key === ' ' || key === 'Spacebar' || e?.code === 'Space' || e?.nativeEvent?.code === 'Space';
    const isEnter = key === 'Enter';
    if (want === 'Space' ? !isSpace : !isEnter) return;
    // Space on anything focusable scrolls the page if it is left alone.
    if (typeof e?.preventDefault === 'function') e.preventDefault();
    toggle();
  };
}

/* Both are SPREAD onto the control rather than passed as a prop. React Native's
 * own types have never heard of `onKeyDown` — off the web there is no such
 * event — and react-native-web forwards it to the DOM element regardless. The
 * cast is confined to these two lines instead of appearing at every call site. */

/** Space, for a custom `role="switch"` Pressable, which already takes Enter. */
export const switchTakesSpaceToo = (toggle: () => void) =>
  ({ onKeyDown: switchKeyHandler('Space', toggle) } as any);

/** Enter, for a React Native `<Switch>`, whose checkbox already takes Space. */
export const switchTakesEnterToo = (toggle: () => void) =>
  ({ onKeyDown: switchKeyHandler('Enter', toggle) } as any);

/* =============================================================================
 * THE SIZE A SWITCH HAS TO BE.
 *
 * React Native Web renders `<Switch>` as a 40 by 20 CSS pixel control, and 20 is
 * under the 24 by 24 that WCAG 2.2 AA asks of a target (2.5.8, Target Size
 * Minimum). It was found by measuring Notification Settings, which carries
 * thirteen of them and had never been audited: thirteen controls in a column,
 * each one a twenty-pixel-high strip, on the screen somebody opens precisely
 * because they are struggling with how much the council is sending them.
 *
 * It is a SCALE rather than a height, and that is not laziness. The root is a
 * fixed-size element with a track and a thumb positioned inside it, so setting
 * a height on the root grows the box and leaves the switch drawn small inside
 * it — a bigger target that still looks like a twenty-pixel switch, which fails
 * the point of the criterion even where it passes the measurement. Scaling grows
 * the control and its target together: 20 × 1.3 = 26, comfortably over the floor
 * rather than exactly on it, because a browser rounding a transform down must
 * not be the thing that decides compliance.
 *
 * Applied through one exported style so the next switch in this app is the right
 * size without anybody having to remember this.
 * ===========================================================================*/
export const switchTargetStyle = { transform: [{ scale: 1.3 }] } as any;

/** A field label in the iConcierge "Label:" style with an optional red star. */
export function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  const styles = useStyles();
  return (
    <Text style={styles.fieldLabel}>
      {/* No colon after a question: "Where will items be placed?:" read as a
          typo on every booking form (9 November). */}
      {children}{typeof children === 'string' && /[?:]\s*$/.test(children) ? '' : ':'}{required ? <Text style={styles.danger}>*</Text> : null}
    </Text>
  );
}

const useStyles = makeStyles(() => ({
  /* Drawn as a text box, so it takes the council theme's box border and
     corner (components.input; defaults 1 and radius.sm). minHeight keeps the
     44-pixel target without clipping a two-line value at 200% text size. */
  select: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderWidth: components.input.borderWidth, borderColor: colors.line, borderRadius: components.input.radius, backgroundColor: colors.white,
    paddingHorizontal: 14, paddingVertical: 14, minHeight: 44,
  },
  selectText: { fontSize: fs(16), color: colors.text, flex: 1, marginRight: 8 },
  taInput: { flex: 1, fontSize: fs(16), color: colors.text, paddingVertical: 0, marginRight: 8 },
  selectOpen: { borderColor: colors.brand, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  menu: { borderWidth: 1, borderTopWidth: 0, borderColor: colors.brand, borderBottomLeftRadius: radius.sm, borderBottomRightRadius: radius.sm, backgroundColor: colors.white, overflow: 'hidden' },
  emptyOpt: { color: colors.textDim, fontSize: fs(14), paddingVertical: 16, textAlign: 'center' },
  /* 44 minimum, like every other control a resident touches in this app:
     react-native-web ignores hitSlop entirely, so a target that leans on it is
     the size of its glyph on the build residents actually run (WCAG 2.5.8). */
  searchBox: {
    minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, fontSize: fs(15),
    color: colors.text, backgroundColor: colors.white,
    borderBottomWidth: 1, borderBottomColor: colors.line,
  },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: components.listRow.paddingV, borderBottomWidth: 1, borderBottomColor: colors.line },
  optionText: { fontSize: fs(16), color: colors.text, flex: 1, marginRight: 8 },
  /* 44 HIGH. Twelve of these across the app — the notification and pensioner
     switches on My Account, and every checkbox intake field in both lodgement
     wizards — rendered 42, two short, because the row was a 26-pixel box with 8
     of padding either side. */
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 8 },
  box: { width: 26, height: 26, borderRadius: 6, borderWidth: 2, borderColor: colors.brandLight, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  boxOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  checkLabel: { ...type.body, color: colors.text },
  // flexWrap is the whole point of this style — see PillRow.
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: spacing(2) },
  pillCell: { flexGrow: 1, flexShrink: 0, flexBasis: '40%', minWidth: 0 },
  // The boundary of a TAPPABLE control, so it needs 3:1 (WCAG 1.4.11). The
  // value here was #d9cfe6 — a pale lilac left over from the legacy purple,
  // measuring 1.50:1 on white, i.e. an outline that was not really there. The
  // derived readable shade of the council's own colour is 5.7:1 and makes these
  // read as the buttons they are.
  /* 44 HIGH, AND IT HAS TO BE SAID AS A HEIGHT RATHER THAN AS PADDING.
   *
   * This is the resident app's primary action control. "Create a Request",
   * "Create Booking", "Book a collection", "Apply for a permit", "Request an
   * appointment", "List my items", "Mark all as read", "Change Password" are all
   * this one component, and measured in the shipped bundle every one of them
   * rendered 41 pixels high: 12 of padding either side of a 13-point line, and
   * no floor under it.
   *
   * Three short of the 44 every platform asks for, on the control a resident
   * taps first on nine of the twelve screens. It cleared the 24-pixel WCAG 2.5.8
   * minimum the gate enforces, which is why nothing had ever said anything — a
   * rule set at the legal floor does not notice a control that is merely
   * awkward, and this one is awkward twelve times over.
   *
   * `minHeight` rather than more padding, because react-native-web's Pressable
   * ignores hitSlop and because the padding has to keep working for the two-line
   * labels this button sometimes carries. */
  pillBtn: { borderWidth: 1, borderColor: colors.brandLight, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 12, minHeight: 44, alignItems: 'center', justifyContent: 'center', flexGrow: 1, alignSelf: 'stretch', backgroundColor: colors.white },
  pillBtnText: { color: colors.brand, fontWeight: '600', fontSize: fs(13), textAlign: 'center' },
  fieldLabel: { ...type.label, color: colors.text, marginBottom: 8, marginTop: 4 },
  /* 44 BY 44 FOR THE CLEAR CROSS. It was an 18px glyph with hitSlop={8}, and
     react-native-web ignores hitSlop, so on the resident's phone the control
     that empties an address field was 18 pixels across. */
  clearBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  /* moved from inline styles (Styling R3) */
  scroll: { maxHeight: 220 },
  // Pressed: a subtle brand tint on rows and pills, a slight fade on the rest.
  pressed: { backgroundColor: colors.brandDim },
  pressedFade: { opacity: 0.85 },
  // Disabled: the same reduced opacity as the shared Button's.
  off: { opacity: 0.55 },
  textDim: { color: colors.textDim },
  optionScroll: { maxHeight: 260 },
  brandBold: { color: colors.brand, fontWeight: '700' },
  danger: { color: colors.danger },
}));
