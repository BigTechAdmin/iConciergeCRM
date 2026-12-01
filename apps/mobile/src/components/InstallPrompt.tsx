import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import { portal } from '../api/portal';

/* =============================================================================
 * "Add to Home Screen", on iPhone, once.
 *
 * ---- THE PROBLEM THIS EXISTS FOR -------------------------------------------
 * On iOS, web push works ONLY after the resident has tapped Share → Add to Home
 * Screen. There is no API that lets a web app detect that they have not, and no
 * API that lets it ask. So on iPhone, every notification this council configures
 * — a bin collection changed, a development application near you, your request
 * has been closed — silently reaches nobody who is running the app in a Safari
 * tab, and neither the council nor the resident is told.
 *
 * The whole of the case for building a native app rests on that one gap
 * (NATIVE-APP.md). Telling the resident how to close it is an afternoon's work
 * and costs a council nothing; a native build costs a developer account, an App
 * Store review on every fix, and residents who update when they feel like it.
 * So this card comes first, and what happens to the numbers afterwards decides
 * the rest.
 *
 * ---- WHO SEES IT, AND WHY THE TEST IS SHAPED LIKE THIS ---------------------
 * Only an iPhone or iPad running Safari, not already installed, that has not
 * dismissed it before. Each half of that matters:
 *
 *   * NOT Android. Android fires `beforeinstallprompt` and offers a real
 *     one-tap install; a hand-written card explaining a menu Android does not
 *     have would be worse than silence.
 *   * NOT desktop. There is no home screen to add to, and desktop browsers do
 *     not carry the iOS push restriction.
 *   * NOT another iOS browser. Chrome, Firefox and Edge on iOS are all Safari
 *     underneath, but their share sheets differ, and — the part that decides it
 *     — a page saved from them does not get the standalone web-push behaviour
 *     the card is promising. Instructions we cannot stand behind are worse than
 *     none.
 *   * NOT if already installed. `navigator.standalone` is the iOS-specific
 *     answer and the only reliable one there; `display-mode: standalone` is the
 *     standard one, and iOS has supported it since 16.4. Both are checked,
 *     because a resident on an older iOS answers only the first and one on a
 *     newer one may answer only the second.
 *   * NOT twice. Dismissal is remembered in this browser's own storage, and
 *     nothing about it is sent anywhere.
 *
 * iPadOS reports itself as a Mac, so the platform test cannot simply look for
 * "iPad": a Mac with a touch screen does not exist, which is what makes
 * `maxTouchPoints > 1` on a "MacIntel" the standard way to tell them apart.
 * ===========================================================================*/

const DISMISSED_KEY = 'lgerp:install-card-dismissed';

function ls(): Storage | null {
  try { return (globalThis as any)?.localStorage || null; } catch { return null; }
}

/** iOS or iPadOS, as far as the browser will admit to it. */
export function isIos(): boolean {
  if (Platform.OS !== 'web') return false;
  const nav: any = (globalThis as any)?.navigator;
  if (!nav) return false;
  const plat = String(nav.platform || '');
  const ua = String(nav.userAgent || '');
  if (/iPhone|iPad|iPod/.test(plat) || /iPhone|iPad|iPod/.test(ua)) return true;
  // iPadOS 13+ says "MacIntel". A real Mac has no touch screen.
  return /Mac/.test(plat) && Number(nav.maxTouchPoints || 0) > 1;
}

/** Safari itself, not one of the other browsers wearing its engine. */
function isSafari(): boolean {
  const ua = String(((globalThis as any)?.navigator?.userAgent) || '');
  if (!/Safari/.test(ua)) return false;
  return !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|YaBrowser/.test(ua);
}

/** Launched from the home screen rather than in a browser tab. */
export function isInstalled(): boolean {
  if (Platform.OS !== 'web') return true;   // a real native build is "installed"
  const g: any = globalThis as any;
  if (g?.navigator?.standalone === true) return true;      // iOS, all versions
  try { return !!g?.matchMedia?.('(display-mode: standalone)')?.matches; } catch { return false; }
}

/** Coarse platform bucket for the counter. Never finer than these three. */
export function reachPlatform(): 'ios' | 'android' | 'other' {
  if (isIos()) return 'ios';
  const ua = String(((globalThis as any)?.navigator?.userAgent) || '');
  return /Android/.test(ua) ? 'android' : 'other';
}

/* ---------------------------------------------------------------------------
 * The measurement.
 *
 * "How many residents run this installed?" is the only question worth asking
 * here, and it can be answered by a COUNT. So a count is all that is kept: the
 * server increments one integer per (day, platform, installed-or-not) and holds
 * nothing else — no account, no session, no device id, no address, no time of
 * day. See db/migrations/0210_resident_app_reach.sql.
 *
 * Reported at most once per calendar day per browser, remembered in that
 * browser's own storage so a resident who opens the app twenty times counts
 * once. That stored date is the only thing this feature writes about anybody,
 * it never leaves the device, and losing it costs one extra count.
 *
 * It fails silently and on purpose. A resident's app must never show an error,
 * or wait, for a number the council collects for its own planning.
 * ------------------------------------------------------------------------- */
const REPORTED_KEY = 'lgerp:reach-reported-on';

export function reportAppReach() {
  if (Platform.OS !== 'web') return;
  const store = ls();
  const today = new Date().toISOString().slice(0, 10);
  try { if (store?.getItem(REPORTED_KEY) === today) return; } catch { /* count it */ }
  portal.appReach(reachPlatform(), isInstalled() ? 'installed' : 'browser')
    .then(() => { try { store?.setItem(REPORTED_KEY, today); } catch { /* fine */ } })
    .catch(() => { /* never surfaced to the resident */ });
}

/**
 * The card. Renders nothing at all unless every condition holds, so a caller can
 * drop it in unconditionally.
 */
export function InstallPrompt() {
  const styles = useStyles();
  const [show, setShow] = React.useState(false);

  React.useEffect(() => {
    if (Platform.OS !== 'web') return;
    let dismissed = false;
    try { dismissed = ls()?.getItem(DISMISSED_KEY) === '1'; } catch { /* show it */ }
    setShow(!dismissed && isIos() && isSafari() && !isInstalled());
  }, []);

  if (!show) return null;

  const dismiss = () => {
    setShow(false);
    try { ls()?.setItem(DISMISSED_KEY, '1'); } catch { /* it will ask once more */ }
  };

  return (
    <View style={styles.card} role="region" aria-label="Add this app to your home screen">
      <View style={styles.row}>
        <View style={styles.mark}>
          <Ionicons name="phone-portrait-outline" size={20} color={colors.brand} />
        </View>
        <View style={styles.fill}>
          <Text accessibilityRole="header" aria-level={2} style={styles.title}>Get council alerts on this iPhone</Text>
          {/* One line, and it says what they GET before what they must DO —
              "tap Share then Add to Home Screen" is an instruction with no
              reason attached, and nobody follows one of those. */}
          <Text style={styles.body}>
            Notifications only reach an iPhone once this app is on your home screen. Tap
            {' '}<Text style={styles.strong}>Share</Text>{' '}
            <Ionicons name="share-outline" size={14} color={colors.text} />
            {' '}at the bottom of Safari, then
            {' '}<Text style={styles.strong}>Add to Home Screen</Text>.
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss the add-to-home-screen tip"
          hitSlop={10}
          onPress={dismiss}
          style={({ pressed }) => [styles.close, pressed && styles.pressedFade]}
        >
          <Ionicons name="close" size={18} color={colors.textDim} />
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  // The quiet brand wash, not a coloured banner: this is an offer, not an alert,
  // and it sits above a screen of tiles that are already carrying colour.
  card: {
    backgroundColor: colors.brandWash,
    borderColor: colors.brandTint,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing(3),
    marginBottom: spacing(3),
  },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing(3) },
  mark: {
    width: 36, height: 36, borderRadius: radius.sm,
    backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center',
  },
  title: { fontSize: fs(14.5), fontWeight: '700', color: colors.text, marginBottom: 3 },
  body: { fontSize: fs(13), lineHeight: 19, color: colors.text },
  strong: { fontWeight: '700' },
  // 24px minimum target (WCAG 2.5.8) — the icon alone is 18.
  /* 44 BY 44, NOT 24 PLUS hitSlop. react-native-web ignores hitSlop entirely,
     and this app is delivered as a web PWA, so on the resident's phone the
     dismiss control was a 24px glyph with nothing around it. The recommended
     minimum is 44. */
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
}));
