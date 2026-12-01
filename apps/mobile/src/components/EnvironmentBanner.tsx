import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { makeStyles, colors, fs } from '../theme';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchEnvironment, type EnvironmentAnswer } from '../api/environment';

/* =============================================================================
 * EnvironmentBanner: the resident's copy of "this is not the real system".
 *
 * =============================================================================
 * WHY THE RESIDENT APP NEEDS ITS OWN, AND WHY IT IS PERMANENT
 * =============================================================================
 * A test environment is a RESTORED COPY of production, so a resident who has
 * been handed a test address signs in and sees their own real rates balance,
 * their own real service requests and their own real correspondence. Nothing on
 * the screen is obviously wrong. Then they report a pothole into a database that
 * is thrown away at the next refresh, and wait for a council that never heard
 * from them. It is also where a council's own staff try the resident experience,
 * and they need to know which of the two they are looking at for exactly the
 * same reason they need it on their own screens.
 *
 * So the rules are the staff band's rules (apps/web/src/EnvironmentBanner.tsx),
 * kept deliberately identical:
 *
 *   * PERMANENT, on every screen, above the header and above the drawer.
 *   * NO control of any kind to put it away. The person who would close it is
 *     the person who is about to forget, and the closing would be remembered for
 *     the rest of the session, which is exactly the period the mistake is made
 *     in. There is no button here, and there is no state for one.
 *   * It takes no focus, sits outside the tab order and traps nothing. It is a
 *     band, not a dialogue.
 *   * The WORDS carry the whole message. Colour is not a signal (WCAG 1.4.1).
 *
 * =============================================================================
 * THE COLOUR IS A LITERAL, AND THAT IS THE POINT
 * =============================================================================
 * Every other surface in this app is painted from `colors.*`, which is DERIVED
 * FROM THE COUNCIL'S OWN COLOUR at run time (theme.ts). That is exactly why the
 * band must not use it: a council's brand could be anything, including a
 * magenta indistinguishable from a warning, or a pale tint that would fail
 * contrast against white text. A warning the same colour as the furniture is not
 * a warning. #a4004b is used nowhere else in the product, in either app, and
 * white on it measures 7.8:1 against the 4.5:1 that AA asks for.
 *
 * =============================================================================
 * THE WORDS ARE WRITTEN FOR A RESIDENT, NOT FOR AN OFFICER
 * =============================================================================
 * The staff band says "You are logged into the Test environment" and adds that
 * nothing sent from it will reach a resident. Handed to a resident that sentence
 * is close to meaningless: they did not choose an environment, they do not have
 * two windows open, they have never heard the word used this way, and the
 * reassuring half is addressed to somebody else entirely.
 *
 * So the API's own `banner` field is READ AND IGNORED here, on purpose. What
 * this says instead is:
 *
 *     "This is the Test version of the council app.
 *      It is a copy used for testing, so anything you do here will not reach
 *      the council."
 *
 * Three decisions in that:
 *   * "version of the council app" is language people already use about apps,
 *     and it does not ask them to learn a word to understand a warning.
 *   * It still NAMES the environment ("Test", "Training", "UAT"), because the
 *     officer who gave them the address needs to confirm it is the one they
 *     meant, and because a council that runs a training copy wants it to say
 *     Training.
 *   * The consequence is stated in the one form that affects the reader: what
 *     they do here does not reach the council. Not "outbound sending is
 *     blocked", not "data here is a copy" on its own, which reads as a technical
 *     aside rather than as "your report will not be actioned".
 *
 * The same two sentences are what serve.cjs paints before the app has loaded, so
 * the handover below is invisible.
 *
 * =============================================================================
 * FIRST PAINT, AND WHO IS ALLOWED TO OVERRULE WHOM
 * =============================================================================
 * A band that appears a second late is a band that appears after the mistake, so
 * there are three sources and they are ranked:
 *
 *   1. serve.cjs writes a plain-HTML band into the page before the bundle is
 *      even parsed (`#lg-env-band`). That is the true first paint, and it is
 *      also the last resort: it survives the app bundle failing to load at all.
 *   2. This component seeds itself from `window.__LGERP__` (the same runtime
 *      config, written by the same server, already present at module scope), so
 *      its FIRST render is already correct and takes over from (1) with no flash
 *      and no gap. Retiring the server's band is what stops there being two.
 *   3. The API answer is the AUTHORITY and replaces both. It is the only one of
 *      the three that can see the database stamp, and (the half that matters)
 *      AN EXPLICIT PRODUCTION ANSWER CLEARS THE BAND. The static server and the
 *      API are configured separately, so a resident server started from a stale
 *      test setting would otherwise leave a band standing on a production system
 *      and teach residents to ignore it.
 *
 * NO ANSWER AT ALL IS NOT AN ANSWER. A probe that times out leaves whatever was
 * already on the screen exactly as it was; it never clears a band and never
 * raises one.
 *
 * =============================================================================
 * THERE IS NO PRODUCTION INDICATOR HERE, DELIBERATELY
 * =============================================================================
 * The staff app also carries a quiet always-on chip, because an officer chooses
 * between two windows all day and the absence of a band is indistinguishable
 * from a band that failed to render. A resident has one app. Telling them they
 * are in the real system is noise on every screen for ever, in exchange for
 * nothing they can act on. Only the abnormal case earns their attention.
 *
 * =============================================================================
 * LAYOUT
 * =============================================================================
 * WEB (what every council actually serves). `position: fixed` across the top
 * with a very high z-index, and the measured height handed back to the document
 * as `body { padding-top }` and as `--lg-chrome-top`. Fixed rather than in the
 * flex flow for one specific reason: react-native-web renders `<Modal>` into a
 * portal appended to <body> with `position: fixed; inset: 0`, so the drawer menu
 * covers anything that is merely at the top of the app's own tree. A band you
 * can get behind by opening the menu is a band you can get behind.
 *
 * The height is MEASURED, never written down. The sentence wraps to two lines on
 * a narrow phone, grows with the browser's larger-text setting and grows again
 * on a long label ("Pre-production"), and a constant would leave either a pink
 * gap or the top of the app underneath the band. Same ResizeObserver reasoning
 * as the staff band's.
 *
 * NATIVE. No portals and no fixed positioning, so the band is simply the first
 * row of the app's column: everything below is pushed down by however tall it
 * is, which is self-correcting at any text size. It also takes the status-bar
 * inset, which is why AppHeader asks `environmentBandShown()` before adding its
 * own. Without that the two would both pay for the notch and the header would
 * carry a blank strip the height of the status bar.
 * ===========================================================================*/

/** The one colour in this app that is not derived from the council's. Read
 *  when the styles are built, not captured at import, so it follows the theme. */
const WARNING_BG = () => colors.environment;

/** The standing second sentence. Identical to the one serve.cjs paints. */
const CONSEQUENCE = 'It is a copy used for testing, so anything you do here will not reach the council.';

/** The headline, from whichever source is currently believed. */
function headlineFor(label: string): string {
  return `This is the ${label} version of the council app.`;
}

/* ---------------------------------------------------------------------------
 * Whether the band is on screen, for the one other component that has to know.
 *
 * Same shape as util/connectivity.ts: module state plus a subscription, rather
 * than a context, because the reader (AppHeader) is many levels below the writer
 * and adding a provider around the whole app to carry one boolean is more
 * machinery than the boolean is worth.
 * ------------------------------------------------------------------------- */
type Listener = () => void;
const listeners = new Set<Listener>();
let bandShown = false;

/** True when the band is currently rendered. Always false on web, where the
 *  band is out of the flow and nothing below it has to make room. */
export function environmentBandShown(): boolean {
  return bandShown;
}

export function subscribeEnvironmentBand(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function setBandShown(next: boolean) {
  if (bandShown === next) return;
  bandShown = next;
  for (const fn of listeners) fn();
}

/** What the band is currently saying, or `null` for "say nothing". */
export type Band = { environment: string; label: string };

/** What the static server put on the page before any JavaScript ran, which is
 *  available at the FIRST render and the API answer is not. Absent, or saying
 *  production, means "nothing to draw" rather than "production confirmed". */
export function bandFromRuntimeConfig(): Band | null {
  try {
    const cfg = (globalThis as any)?.window?.__LGERP__ as
      { environment?: string; environmentLabel?: string } | undefined;
    const name = String(cfg?.environment ?? '').trim().toLowerCase();
    if (!name || name === 'production') return null;
    return { environment: name, label: cfg?.environmentLabel || (name.charAt(0).toUpperCase() + name.slice(1)) };
  } catch {
    return null;
  }
}

/**
 * What the band should say once the API has been asked. Pure, and exported, so
 * the three answers that matter can be asserted without a browser.
 *
 *   an explicit PRODUCTION answer  → null. The band comes DOWN, even though the
 *                                    page was served with one. This is the whole
 *                                    reason the API is allowed to overrule the
 *                                    server: a stale test setting on the static
 *                                    server must not leave a standing warning on
 *                                    a real council's app.
 *   any other answer               → that environment, by its own name.
 *   NO answer                      → `current`, untouched. A probe that timed out
 *                                    knows nothing, and knowing nothing is not a
 *                                    reason to change what a resident is reading.
 */
export function bandFromAnswer(answer: EnvironmentAnswer | null, current: Band | null): Band | null {
  if (!answer) return current;
  if (answer.isProduction) return null;
  return { environment: answer.environment, label: answer.environmentLabel || answer.environment };
}

/** The document, or null off the web. Everything below that touches the page is
 *  behind this, so the native build carries none of it. */
function doc(): any {
  if (Platform.OS !== 'web') return null;
  try { return (globalThis as any)?.document || null; } catch { return null; }
}

/**
 * Take down the plain-HTML band serve.cjs injected, and the style rule that
 * reserved room for it.
 *
 * Called only once this component has something of its own to say, either because it is
 * drawing its own band, or the API has explicitly answered production. Until one
 * of those is true the server's opinion is the best one available and stands.
 *
 * The style element goes too, not just the band: it carries
 * `body { padding-top: 44px !important }`, which would otherwise outrank the
 * measured padding set below and leave a pink-sized gap on a production system.
 */
function retireServerBand() {
  const d = doc();
  if (!d) return;
  for (const id of ['lg-env-band', 'lg-env-band-style']) {
    const el = d.getElementById(id);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
}

/* ---------------------------------------------------------------------------
 * The rule that keeps the drawer out from in front of the band.
 *
 * WHAT WENT WRONG, AND WHY A BIGGER Z-INDEX WAS NOT THE ANSWER. The band is
 * `position: fixed` with a z-index of 2147483000 for exactly this reason, and
 * it lost anyway: with the menu open, `document.elementFromPoint` at the band's
 * own centre returned a drawer element, and only a thin sliver of pink survived
 * beside the 360px panel. A sighted resident on a test system who opened the
 * menu saw no warning at all. (The band stays in the accessibility tree
 * throughout, so a screen-reader user still got it — this is a failure against
 * the band's own safety rule, stated at the top of this file, rather than a
 * WCAG one.)
 *
 * The cause is stacking contexts, not paint order. react-native-web gives EVERY
 * `<View>` `position: relative; z-index: 0`, so the app's own root view is a
 * stacking context whose z-index is 0, and the band's enormous number only ever
 * competed INSIDE it. The drawer is rendered through a portal appended to
 * <body>, outside that context, in a container react-native-web fixes across
 * the viewport at `z-index: 9999`. 9999 beats 0, and nothing the band says
 * about itself can change that: raising its number again would have changed
 * nothing, and raising the app root's would have put every screen in front of
 * every modal.
 *
 * So this is the other fix the layout note above offers — INSET THE MODAL. The
 * band already publishes its measured height as `--lg-chrome-top`; this rule
 * hands that to react-native-web's modal overlay, so the drawer and both action
 * sheets begin below the band instead of over it. It is scoped to a <div> that
 * is a child of <body> and is not #root, so it can only ever match an overlay
 * in one of those portals and never anything the app renders inside its own
 * tree; and the 0px fallback means it does nothing at all on a production
 * install, where there is no band and no variable.
 * ------------------------------------------------------------------------- */
const MODAL_INSET_ID = 'lg-app-chrome-inset';
/* Two selectors, because react-native-web's portal has two fixed layers and
 * `position: fixed` is resolved against the VIEWPORT, so moving the outer one
 * does not move the inner. The first is the portal's own animation container,
 * which is the transparent, full-screen, z-index 9999 layer that was sitting in
 * front of the band and swallowing anything aimed at it; the second is the
 * dialog inside it, which is where the scrim and the panel are drawn. */
const MODAL_INSET_CSS =
  'body > div:not(#root) > div,'
  + 'body > div:not(#root) [aria-modal="true"]'
  + '{top:var(--lg-chrome-top,0px)!important}';

function insetModalsBelowBand(on: boolean) {
  const d = doc();
  if (!d) return;
  const existing = d.getElementById(MODAL_INSET_ID);
  if (!on) {
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    return;
  }
  if (existing) return;
  const style = d.createElement('style');
  style.id = MODAL_INSET_ID;
  style.textContent = MODAL_INSET_CSS;
  (d.head || d.documentElement)?.appendChild(style);
}

export function EnvironmentBanner() {
  const insets = useSafeAreaInsets();
  // Seeded, so the first render is already right rather than right a moment
  // later. `null` here means "nothing to show", not "production".
  const [env, setEnv] = useState<Band | null>(bandFromRuntimeConfig);
  // Set once the API has spoken, whichever way it spoke. It is what licenses
  // taking the server's band down on a production install.
  const [answered, setAnswered] = useState(false);
  const ref = useRef<any>(null);

  useEffect(() => {
    let live = true;
    fetchEnvironment().then((answer: EnvironmentAnswer | null) => {
      if (!live || !answer) return;      // no answer changes nothing at all
      setAnswered(true);
      setEnv((current) => bandFromAnswer(answer, current));
    });
    return () => { live = false; };
  }, []);

  /* Publish what the rest of the layout needs, and take it back when the band
   * goes. `useLayoutEffect` rather than `useEffect` so the page is padded in the
   * same frame the band is painted in, instead of the app visibly jumping down
   * one frame later. */
  useLayoutEffect(() => {
    setBandShown(Platform.OS !== 'web' && !!env);
    const d = doc();
    if (!d) return;
    if (env || answered) retireServerBand();

    const root = d.documentElement;
    const el = ref.current;
    if (!env || !el || !el.getBoundingClientRect) {
      root?.style?.removeProperty('--lg-chrome-top');
      d.body?.style?.removeProperty('padding-top');
      d.body?.style?.removeProperty('box-sizing');
      // Nothing to get behind, so the modal overlay goes back to full height.
      insetModalsBelowBand(false);
      return;
    }
    // There IS a band, so the drawer and the action sheets start below it.
    insetModalsBelowBand(true);
    const apply = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      root?.style?.setProperty('--lg-chrome-top', `${h}px`);
      /* The band is fixed, so it is out of the flow and would otherwise cover
       * the top of the app. This is what puts the app back underneath it.
       *
       * `box-sizing` is not decoration and it is not optional. The exported page
       * sets `html, body { height: 100% }`, `body { overflow: hidden }` and
       * `#root { height: 100% }` (see dist/index.html, which is Expo's own
       * reset). Padding a content-box body therefore makes the document a band
       * taller than the window, and the app's LAST band-height (the offline
       * strip among it) is pushed off the bottom and clipped away by that
       * `overflow: hidden`. With border-box the body stays exactly one window
       * tall and the app is inset into it instead. */
      if (d.body) {
        d.body.style.boxSizing = 'border-box';
        d.body.style.paddingTop = `${h}px`;
      }
    };
    apply();
    // Zoom, the browser's text-size setting, a window narrow enough to wrap the
    // sentence: all change the height and none of them re-render this component.
    const RO = (globalThis as any).ResizeObserver;
    const ro = RO ? new RO(apply) : null;
    if (ro) ro.observe(el);
    const w = (globalThis as any).window;
    w?.addEventListener?.('resize', apply);
    return () => {
      if (ro) ro.disconnect();
      w?.removeEventListener?.('resize', apply);
    };
  }, [env, answered]);

  useEffect(() => () => { setBandShown(false); insetModalsBelowBand(false); }, []);

  return <BandView band={env} topInset={insets.top} innerRef={ref} />;
}

/**
 * The band itself, with no state and no effects.
 *
 * Split out for the same reason the staff app splits `ChipView` off its chip:
 * the one thing in this app whose entire job is to be SEEN should be assertable
 * by RENDERING it, in each of its cases, rather than by reading its source and
 * hoping. `db/residentmoduletest.js` reads it; the DOM it produces is what was
 * actually checked.
 */
export function BandView({ band, topInset = 0, innerRef }:
  { band: Band | null; topInset?: number; innerRef?: any }) {
  const styles = useStyles();
  if (!band) return null;

  const headline = headlineFor(band.label);

  return (
    <View
      ref={innerRef}
      /* An alert, announced, with the announcement written out by hand.
       *
       * react-native-web 0.19 maps none of `accessibilityState`, and the repo has
       * learned not to trust the rest of the accessibility* family to reach the
       * DOM either, so the attributes a browser and a screen reader actually read
       * are written as aria-* here and the accessibility* props are kept beside
       * them for the native builds. `aria-label` fixes exactly WHAT is said, so
       * the announcement cannot depend on how a particular reader stitches the
       * two lines together. (There is no aria-atomic: `role="alert"` already
       * implies it, and react-native-web 0.19 drops the attribute anyway, so
       * writing it would only look like a guarantee.)
       *
       * There is nothing here to focus and nothing to press. No tabIndex either:
       * a band is not a stop on the way to anything, and the only reason to make
       * one reachable would be to put a control in it. */
      role="alert"
      aria-live="assertive"
      aria-label={`${headline} ${CONSEQUENCE}`}
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      accessibilityLabel={`${headline} ${CONSEQUENCE}`}
      id="lg-app-env-band"
      {...webDataAttributes(band.environment)}
      style={[
        styles.band,
        Platform.OS === 'web' ? WEB_FIXED : { paddingTop: topInset + 7 },
      ]}
    >
      <Text style={styles.headline}>{headline}</Text>
      <Text style={styles.consequence}>{CONSEQUENCE}</Text>
    </View>
  );
}

/* `data-lg-environment`, the same attribute the staff band carries, so a support
 * call can be answered by looking at the page rather than by asking somebody
 * what their server was started with.
 *
 * react-native-web turns `dataSet` into data-* attributes; React Native's own
 * types have never heard of it, because off the web there is no such thing. The
 * cast is confined to this one function rather than loosened at the call site,
 * and off the web it hands back nothing at all. */
function webDataAttributes(environment: string): any {
  if (Platform.OS !== 'web') return {};
  return { dataSet: { lgEnvironment: environment } };
}

/* `position: 'fixed'` is real in react-native-web and absent from the React
 * Native style types, which only know absolute / relative / static. The cast is
 * the whole reason this is a constant rather than an inline style: it is one
 * place, named, rather than an `any` sprinkled through the render.
 *
 * The z-index is the same very large number serve.cjs uses on the band it
 * injects, and it has to be: react-native-web's Modal portal is appended to
 * <body> after the app root with `position: fixed; inset: 0`, so anything
 * ordinary loses to it on paint order alone. */
const WEB_FIXED = {
  position: 'fixed',
  top: 0,
  left: 0,
  right: 0,
  zIndex: 2147483000,
} as any;

const useStyles = makeStyles(() => ({
  band: {
    backgroundColor: WARNING_BG(),
    paddingHorizontal: 14,
    paddingTop: 7,
    paddingBottom: 7,
    // No opacity, no animation, no transform. It arrives and it stays.
    alignItems: 'center',
  },
  headline: {
    color: colors.white,
    fontSize: fs(13.5),
    fontWeight: '700',
    lineHeight: 18,
    textAlign: 'center',
  },
  consequence: {
    color: colors.white,
    fontSize: fs(13),
    fontWeight: '400',
    lineHeight: 17,
    textAlign: 'center',
  },
}));
