import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import type { StyleProp, TextStyle } from 'react-native';
import { colors, radius, shadow, spacing, type, components, makeStyles, fs } from '../theme';
import { contrast, overWhite, parseHex, toHex } from '../brand';
import { Ionicons } from './icons';

/** A rounded, soft-shadow card — the primary surface used across the app. */
export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  return <View style={[styles.card, style]}>{children}</View>;
}

/** A brand pill button with primary / ghost / danger variants + busy state. */
export function Button({
  title,
  onPress,
  variant = 'primary',
  busy,
  disabled,
  style,
  accessibilityLabel,
}: {
  title: string;
  onPress?: () => void;
  variant?: 'primary' | 'ghost' | 'danger';
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  /**
   * What a screen reader should announce instead of the visible title.
   *
   * For the case where the title alone is not a sentence: five "Remove" buttons
   * down a list of photographs read as five identical controls in the buttons
   * rotor, with nothing to say which photograph each one removes. The visible
   * word stays short because the row beside it supplies the context visually;
   * this supplies it to somebody who cannot see the row.
   *
   * Defaults to the title, which is right for every other button in the app.
   */
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const isGhost = variant === 'ghost';
  const isDanger = variant === 'danger';
  const fg = isGhost ? colors.brand : isDanger ? colors.danger : colors.onBrand;
  const look = isGhost ? styles.btnGhost : isDanger ? styles.btnDanger : styles.btnPrimary;
  const lookText = isGhost ? styles.btnTextGhost : isDanger ? styles.btnTextDanger : styles.btnTextPrimary;
  const off = disabled || busy;
  // React Native Web only emits role="button" when the component asks for it.
  // Without the three accessibility attributes below, a Pressable renders as a
  // focusable div with no role at all: reachable, operable, and announced as a
  // plain run of text, so a screen-reader user cannot tell it is a control and
  // it never appears in the buttons rotor. That is WCAG 4.1.2 (Name, Role,
  // Value) at Level A, and this is the primary button of the whole app,
  // "Sign in" included.
  //
  // ---- Why `disabled` is passed to the Pressable, and aria-* written by hand -
  // A disabled Button used to say so in exactly two ways, and neither of them
  // reached the browser. `onPress={off ? undefined : onPress}` removes the
  // handler, which makes the control silently do nothing when it is activated,
  // and `accessibilityState={{ disabled, busy }}` is not mapped by React Native
  // Web 0.19 at all (createDOMProps handles aria-* and Pressable's own
  // `disabled` prop, and ignores accessibilityState). So the only remaining cue
  // that a Button was off was 55 percent opacity: colour alone (WCAG 1.4.1), on
  // a control that still reported itself to assistive technology as an ordinary
  // enabled button and still took a tab stop (WCAG 4.1.2). A resident met that
  // as an app that had stopped responding, which is what the venue Continue
  // button's own comment had already predicted.
  //
  // Passing `disabled` to the Pressable is what fixes it: React Native Web's
  // Pressable sets aria-disabled from that prop and drops the element out of the
  // tab order. accessibilityState stays for the native builds; the aria-*
  // attributes are what the web build, and an audit tool, actually read.
  return (
    <Pressable
      disabled={!!off}
      onPress={off ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      aria-disabled={off ? true : undefined}
      aria-busy={busy ? true : undefined}
      style={({ pressed }) => [
        styles.btn,
        look,
        off ? styles.btnDisabled : pressed && styles.btnPressed,
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[styles.btnText, lookText]}>{title}</Text>}
    </Pressable>
  );
}

/** A labelled text field with optional required marker + error line. */
export function Field({
  label,
  required,
  error,
  invalid,
  describedBy,
  ...rest
}: TextInputProps & {
  label?: string;
  required?: boolean;
  /** This field's own error line, shown beneath the box and tied to it. */
  error?: string;
  /**
   * The field is one of the ones a SCREEN-LEVEL error is about, where the
   * wording lives in a Banner rather than under this box. See the note below.
   */
  invalid?: boolean;
  /** The id of the element carrying that wording, usually a Banner's. */
  describedBy?: string;
}) {
  const styles = useStyles();
  // A stable id per field instance so the error line can be pointed at, and the
  // label can name the box, without the caller having to invent one.
  const uid = React.useId();
  const inputId = `f-${uid}`;
  const errId = `e-${uid}`;
  // ---- Which description the box points at ---------------------------------
  // A field's own error line wins, because it is the specific one. Failing
  // that, a screen-level banner the caller has named: on sign-in there is no
  // per-field wording to show ("Incorrect email or password" is about the pair),
  // and a resident moving back through the form still has to be told which two
  // boxes the message was about.
  const isInvalid = !!error || !!invalid;
  const describe = error ? errId : (invalid && describedBy) || describedBy || undefined;
  /* SHOW PASSWORD (crm-2026-11-05c). Every password box in the resident app
     is this Field with secureTextEntry, so the eye lives here and reaches all
     of them: sign in, sign up, change and set password, step-up, turning off
     two-step sign-in. A real button with a name that says what it will do, and
     aria-pressed so a screen reader hears whether the text is showing. */
  const isSecret = !!(rest as any).secureTextEntry;
  const [shown, setShown] = React.useState(false);
  // A box that cannot be typed in says so, to assistive technology and to the
  // eye, rather than looking like one that has stopped responding (R4).
  const readOnly = rest.editable === false;
  return (
    <View style={styles.bottom4}>
      {!!label && (
        <Text nativeID={`l-${uid}`} style={styles.label}>
          {label}
          {required ? <Text style={styles.danger}> *</Text> : null}
        </Text>
      )}
      <View style={styles.middle}>
      <TextInput
        placeholderTextColor={colors.textDim}
        // ---- What was missing here ----------------------------------------
        // The label was a <Text> sitting above the box with nothing tying them
        // together, so every field in the resident app announced as "edit,
        // blank" (WCAG 3.3.2 / 4.1.2). The error line had the same problem from
        // the other end: it was red text below the box, related to it only by
        // position, so a screen reader never connected the two and a colour-blind
        // user had the wording but not which field it belonged to (WCAG 1.4.1,
        // 3.3.1). `accessibilityLabel` names the box; `aria-describedby` and
        // `aria-invalid` attach the error to it and mark it as in error.
        //
        // These are written as aria-* by hand and NOT as `accessibilityState`,
        // for the same reason everything else in this app is: react-native-web
        // 0.19 maps aria-* and ignores accessibilityState entirely, so a state
        // declared the React Native way reaches nothing at all on the web build,
        // which is the build councils serve. Measured on the running app before
        // this change: every field on every screen returned aria-invalid null
        // and aria-describedby null, INCLUDING the sign-in boxes after
        // "Incorrect email or password" (WCAG 3.3.1 Error Identification).
        //
        // `aria-required` is here rather than only in the name because a name
        // that ends ", required" is a sentence a reader may or may not say at
        // the point the resident is in the box; the attribute is the part
        // assistive technology can act on, and it is what a form-filling
        // assistant reads to decide what may be left blank.
        nativeID={inputId}
        accessibilityLabel={label ? `${label}${required ? ', required' : ''}` : undefined}
        aria-describedby={describe}
        aria-invalid={isInvalid ? true : undefined}
        aria-required={required ? true : undefined}
        accessibilityState={{ disabled: readOnly }}
        aria-disabled={readOnly ? true : undefined}
        style={[styles.input, isInvalid && styles.invalid, isSecret && styles.secretInput, readOnly && styles.inputOff]}
        {...rest}
        secureTextEntry={isSecret ? !shown : (rest as any).secureTextEntry}
      />
      {isSecret && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown ? `Hide ${label ? label.toLowerCase() : 'password'}` : `Show ${label ? label.toLowerCase() : 'password'}`}
          aria-pressed={shown}
          onPress={() => setShown((v) => !v)}
          style={({ pressed }) => [styles.eye, pressed && styles.btnPressed]}
        >
          <Ionicons name={shown ? 'eye-off-outline' : 'eye-outline'} size={22} color={colors.textDim} />
        </Pressable>
      )}
      </View>
      {/* Rendered ALWAYS, empty when there is nothing wrong, for the same
          reason the Banner below is: a region created at the moment it gets its
          message is a region assistive technology was never watching (WCAG
          4.1.3). Empty, it draws nothing and takes no height. */}
      <Text nativeID={errId} accessibilityLiveRegion="polite" aria-live="polite" style={error ? styles.errText : styles.errTextEmpty}>{error || ''}</Text>
    </View>
  );
}

/** A small coloured status pill (uses the request status colour when given). */
/**
 * The pill's text colour: the tone itself where it reads at 4.5:1 on its own
 * tint, otherwise the same hue darkened until it does. The warning amber
 * measured 4.44:1 and the danger red 4.47:1 on their tints (axe, resident
 * sweep, 4 November 2026, on Orders and notices and My invoices): fine as text
 * on white, just short of WCAG 1.4.3 on the pale fill behind it.
 */
function pillText(c: string): string {
  const rgb = parseHex(c);
  if (!rgb) return c;
  const tint = overWhite(rgb, 0x22 / 255);
  let t = rgb;
  for (let i = 0; i < 20 && contrast(t, tint) < 4.6; i++) t = t.map((v) => v * 0.92) as typeof rgb;
  return toHex(t);
}

export function StatusPill({ label, color }: { label: string; color?: string | null }) {
  const styles = useStyles();
  const c = color || colors.brandLight;
  return (
    <View style={[styles.pill, { backgroundColor: c + '22', borderColor: c }]}>
      <Text style={[styles.pillText, { color: pillText(c) }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Banner({ kind = 'error', children, nativeID }: { kind?: 'error' | 'success' | 'info'; children?: React.ReactNode; nativeID?: string }) {
  const styles = useStyles();
  const map = {
    error: { bg: colors.dangerBg, fg: colors.danger },
    success: { bg: colors.successBg, fg: colors.success },
    info: { bg: colors.brandDim, fg: colors.brand },
  }[kind];
  // Nothing to say yet. `false`, `null`, `undefined` and the empty string all
  // mean the same thing here, because the call sites hold their message in
  // state and that state starts empty.
  const empty = children === null || children === undefined || children === false || children === '';
  return (
    // ---- Why this container is rendered even when it is empty ---------------
    // A banner is a status message: it appears after an action, without focus
    // moving to it, so nothing announces it unless it is a live region. Every
    // "Incorrect email or password" and "Your request was lodged" in this app
    // came through here and was silent (WCAG 4.1.3 Status Messages, AA).
    //
    // Giving it role="alert" was only half the fix, and the half that does not
    // work on its own. A live region is a PROMISE MADE IN ADVANCE: assistive
    // technology watches an element it already knows about and speaks what
    // changes inside it. This banner used to be created at the same moment as
    // its message — `{!!error && <Banner>…</Banner>}` — so before a submit there
    // was no live region on the screen at all, and what arrived was not a
    // change inside a watched region but a brand-new element. Measured on the
    // running app: the sign-in screen held zero live regions before the submit
    // and one after, and a blind resident pressing Sign in got silence and a
    // red box they had no reason to go looking for.
    //
    // So the container is always here, and only its TEXT is written. Empty it
    // has no background, no padding and no height, so nothing is drawn and
    // nothing takes up room; the region is simply already being watched when
    // the message lands. The call sites therefore say
    // `<Banner kind="error">{error}</Banner>` rather than guarding it, and
    // `db/residentmoduletest.js` fails the build if a screen starts guarding one
    // again.
    //
    // Errors are assertive because they stop the resident getting any further;
    // success and info are polite so they wait for a gap in speech. The aria-*
    // attributes are written out beside the React Native ones because
    // react-native-web 0.19 is what actually decides the DOM.
    <View
      nativeID={nativeID}
      style={empty ? styles.bannerEmpty : [styles.banner, { backgroundColor: map.bg }]}
      accessibilityRole={kind === 'error' ? 'alert' : undefined}
      accessibilityLiveRegion={kind === 'error' ? 'assertive' : 'polite'}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
    >
      {empty ? null : <Text style={[styles.textSized, { color: map.fg }]}>{children}</Text>}
    </View>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  // Visually a heading; without the role it was one more line of text, so the
  // resident app had no document outline for a screen reader to navigate by
  // (WCAG 1.3.1, Level A).
  // aria-level 2: React Native Web makes every header aria-level 1, which would
  // put every section title on a screen level with the screen's own heading.
  return <Text accessibilityRole="header" aria-level={2} style={styles.section}>{children}</Text>;
}

export function Loading({ label }: { label?: string }) {
  const styles = useStyles();
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={colors.brand} size="large" />
      {!!label && <Text style={styles.textDimTop}>{label}</Text>}
    </View>
  );
}

export function EmptyState({ icon, title, body }: { icon?: React.ReactNode; title: string; body?: string }) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      {icon}
      <Text style={styles.h3InkTop}>{title}</Text>
      {!!body && <Text style={styles.textDimCentreTop}>{body}</Text>}
    </View>
  );
}

/**
 * A long explanation, put away by name.
 *
 * WHY THE RESIDENT APP NEEDED THIS. The staff app has had `Explainer` in
 * apps/web/src/ScreenTabs.tsx for several builds: anything that is worth saying
 * but not worth reading every time goes behind a disclosure whose label NAMES
 * what is inside it. The resident app had no such control, so every explanation
 * it had was always open, and that is measurable rather than a matter of taste.
 * Measured by db/shot-resident-sweep.mjs, Notification Settings carried 1,221
 * characters of prose, the most of any screen in the resident app, and the
 * screen is about eleven switches.
 *
 * Two rules, both borrowed from the staff one because the point is that the two
 * halves of the product behave the same way:
 *
 *   • The label names the contents. Never "More", never "Learn more": a
 *     disclosure a resident cannot predict the contents of is one they either
 *     open every time or never open at all (WCAG 2.4.6).
 *   • Open state is announced, not drawn. `aria-expanded` rides on the control,
 *     because a rotating chevron is not available to a screen reader and the
 *     colour change is not available to anybody who cannot see it (WCAG 1.4.1).
 */
export function Explainer({ summary, children, defaultOpen = false }: {
  /** Names what is inside. Not "More", not "Learn more". */
  summary: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const styles = useStyles();
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <View style={styles.explainer}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen((o) => !o)}
        /* No hitSlop. react-native-web ignores it entirely, so a control that
           leans on it is the size of its glyph on the build a resident
           actually uses; styles.explainerBtn declares a real 44-pixel
           minimum instead. db/residentmoduletest.js holds the whole app to
           that, and caught this control the first time it was written. */
        style={({ pressed }) => [styles.explainerBtn, pressed && styles.btnPressed]}
      >
        <Text style={styles.explainerSummary}>{summary}</Text>
        <Text style={styles.explainerCaret}>{open ? '\u2212' : '+'}</Text>
      </Pressable>
      {open && <View style={styles.explainerBody}>{children}</View>}
    </View>
  );
}

/** The one paragraph a screen is allowed to open with, in one place so it is
 *  the same size and colour on every screen that has one. */
export function Lede({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.lede}>{children}</Text>;
}

/**
 * A sentence that tells a resident what publishing this will show other people.
 *
 * WHY IT IS A CONTROL AND NOT A STYLE. The resident app had two of these, about
 * the same act — listing an item on the noticeboard publishes your collection
 * address — written in two different weights: the board's version in the ink
 * colour, the booking form's in the dim colour used for field hints. The dim one
 * is the wrong one, and not as a matter of taste: a hint tells you how to fill a
 * box in and this tells you what strangers will be able to see. The consequence
 * of an action cannot be quieter than the instructions for performing it.
 *
 * So there is one of them, it is in the ink colour, and it carries a lock beside
 * it — because a privacy consequence that is distinguished from a hint only by
 * being very slightly darker is distinguished from it by nothing at all for a
 * reader who cannot see colour well (WCAG 1.4.1).
 */
export function PrivacyNote({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.privacyNote}>
      <Text style={styles.privacyIcon}>{'\u{1F512}'}</Text>
      <Text style={styles.privacyText}>{children}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  /* Corner and padding are the council theme's (components.card), so a council
     can square off or tighten every card at once. Defaults match the old
     radius.md and spacing(4). */
  card: { backgroundColor: colors.card, borderRadius: components.card.radius, padding: components.card.padding, ...shadow.card },
  explainer: { marginTop: spacing(2) },
  explainerBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, minHeight: 44 },
  explainerSummary: { color: colors.brand, fontWeight: '700', fontSize: fs(13.5), flexShrink: 1 },
  explainerCaret: { color: colors.brand, fontWeight: '700', fontSize: fs(15) },
  explainerBody: { paddingBottom: spacing(2) },
  lede: { color: colors.textDim, fontSize: fs(13.5), lineHeight: 20, marginBottom: spacing(3) },
  privacyNote: { flexDirection: 'row', gap: 7, marginTop: spacing(2), marginBottom: spacing(3) },
  privacyIcon: { fontSize: fs(13), lineHeight: 18 },
  privacyText: { flex: 1, color: colors.text, fontSize: fs(12.5), lineHeight: 18, fontWeight: '600' },
  /* Corner, vertical padding and weight are the council theme's
     (components.button); the defaults are the old pill, 13 and bold. minHeight,
     never height, so a two-line label at 200% text size grows the button. */
  btn: { borderRadius: components.button.radius, paddingVertical: components.button.paddingV, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  btnText: { fontSize: fs(15), fontWeight: components.button.fontWeight as TextStyle['fontWeight'] },
  btnPrimary: { backgroundColor: colors.brand, borderColor: 'transparent', borderWidth: 0 },
  btnGhost: { backgroundColor: colors.white, borderColor: colors.brand, borderWidth: 1 },
  btnDanger: { backgroundColor: colors.dangerBg, borderColor: 'transparent', borderWidth: 0 },
  btnTextPrimary: { color: colors.onBrand },
  btnTextGhost: { color: colors.brand },
  btnTextDanger: { color: colors.danger },
  // The pressed and disabled looks every control in this file shares.
  btnPressed: { opacity: 0.85 },
  btnDisabled: { opacity: 0.55 },
  label: { ...type.label, color: colors.text, marginBottom: 6 },
  /* Border width and corner are the council theme's (components.input); the
     defaults are the old 1 and radius.sm. */
  input: {
    borderWidth: components.input.borderWidth,
    borderColor: colors.line,
    backgroundColor: colors.white,
    borderRadius: components.input.radius,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: fs(15),
    color: colors.text,
  },
  /* The show-password eye, inside the right of the box: 44 by 44 so it is a
     real target on a phone, and absolutely placed so the box keeps its width. */
  eye: { position: 'absolute', right: 2, top: 0, bottom: 0, width: 48, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  inputOff: { opacity: 0.6 },
  errText: { color: colors.danger, fontSize: fs(12), marginTop: 4 },
  // The same live region with nothing in it: present for assistive technology
  // to watch, and drawing nothing at all.
  errTextEmpty: { height: 0, margin: 0, padding: 0 },
  pill: { borderRadius: components.chip.radius, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: fs(12), fontWeight: '700' },
  banner: { borderRadius: radius.sm, padding: 12, marginBottom: spacing(3) },
  // The banner with nothing in it: no colour, no padding, no height, and still
  // in the document so a screen reader is already watching it. See Banner.
  bannerEmpty: { height: 0, margin: 0, padding: 0 },
  section: { ...type.label, color: colors.brand, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: spacing(2), marginTop: spacing(2) },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing(8) },
  empty: { alignItems: 'center', justifyContent: 'center', padding: spacing(8) },
  /* moved from inline styles (Styling R3) */
  bottom4: { marginBottom: spacing(4) },
  danger: { color: colors.danger },
  middle: { position: 'relative', justifyContent: 'center' },
  invalid: { borderColor: colors.danger },
  secretInput: { paddingRight: 52 },
  textSized: { fontSize: fs(13) },
  textDimTop: { color: colors.textDim, marginTop: spacing(3) },
  h3InkTop: { ...type.h3, color: colors.text, marginTop: spacing(3) },
  textDimCentreTop: { color: colors.textDim, textAlign: 'center', marginTop: spacing(2) },
}));
