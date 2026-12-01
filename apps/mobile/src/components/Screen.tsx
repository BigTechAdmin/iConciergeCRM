import React from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, makeStyles, onThemeChange } from '../theme';
import { AppHeader } from './AppHeader';

/* ---- A visible keyboard focus ring on the web build (Styling R4) ----------
   react-native-web draws no focus indicator of its own and offers no reliable
   `focused` style state, so a resident moving through the app with Tab could
   not see where they were (WCAG 2.4.7 Focus Visible, AA). The exported
   index.html is rewritten by every `expo export`, and serve.cjs is not the
   place for app styling, so the one global rule lives here: injected once into
   document.head when this module is first loaded (at start-up, because the
   navigator imports every screen and they import this), and rewritten whenever
   the council theme changes so the ring is always the council's brand colour.
   `:focus-visible` means a mouse or touch press does not draw it; only keyboard
   focus does. `!important` because react-native-web writes some controls
   (text boxes especially) with an inline `outline: none`. Guarded for the
   native builds and for any render without a document. */
const FOCUS_STYLE_ID = 'lg-focus-ring';
function writeFocusRing(): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || !document.head) return;
  let el = document.getElementById(FOCUS_STYLE_ID) as HTMLStyleElement | null;
  if (!el) { el = document.createElement('style'); el.id = FOCUS_STYLE_ID; document.head.appendChild(el); }
  el.textContent = `:focus-visible { outline: 3px solid ${colors.brand} !important; outline-offset: 2px !important; }`;
}
if (Platform.OS === 'web' && typeof document !== 'undefined') {
  writeFocusRing();
  onThemeChange(() => writeFocusRing());
}

/**
 * Standard signed-in screen chrome: the purple header plus a padded, optionally
 * pull-to-refresh scroll body on the app background. `scroll={false}` gives a
 * plain flex container (for screens that manage their own list/scroll).
 */
export function Screen({
  title,
  showMenu,
  canGoBack,
  onBack,
  children,
  scroll = true,
  refreshing,
  onRefresh,
  footer,
  footerNote,
  scrollToEndOn,
}: {
  title: string;
  showMenu?: boolean;
  canGoBack?: boolean;
  /** What the header's back arrow does, when it should not leave the screen:
   *  a wizard steps back one step instead of throwing the booking away
   *  (13 November resident testing). */
  onBack?: () => void;
  children: React.ReactNode;
  scroll?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  footer?: React.ReactNode;
  /** A message that belongs beside the footer's button: chiefly the "fill in
   *  this field" error from pressing it. Shown directly above the button, so
   *  a resident who presses Continue and goes nowhere sees why without
   *  scrolling back to the top (Gloria's 5 November evening list). */
  footerNote?: React.ReactNode;
  /** When this changes to something truthy, the body scrolls to its foot, once
   *  the new content has been laid out. Used where a press on the footer button
   *  adds a card at the bottom of the form (the possible-duplicate prompt), so
   *  the resident sees it without hunting for it. */
  scrollToEndOn?: unknown;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const scrollRef = React.useRef<React.ElementRef<typeof ScrollView>>(null);
  const pendingEnd = React.useRef(false);
  React.useEffect(() => {
    if (!scrollToEndOn) return;
    pendingEnd.current = true;
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [scrollToEndOn]);
  return (
    <View style={styles.root}>
      <AppHeader title={title} showMenu={showMenu} canGoBack={canGoBack} onBack={onBack} />
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* The screen body is this app's `main` landmark. It is the only way past
            the header for somebody navigating by landmark, and there is no skip
            link to offer instead — a React Native surface has no anchor to skip
            to. Before this the resident app exposed no landmark of any kind, so
            every screen began by re-reading the same three header controls.
            See the note in AppHeader.tsx. */}
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            onContentSizeChange={() => { if (pendingEnd.current) { pendingEnd.current = false; scrollRef.current?.scrollToEnd({ animated: true }); } }}
            role="main"
            contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing(8) }]}
            keyboardShouldPersistTaps="handled"
            refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.brand} /> : undefined}
          >
            {children}
          </ScrollView>
        ) : (
          <View role="main" style={styles.fill}>{children}</View>
        )}
      </KeyboardAvoidingView>
      {footer ? <View style={[styles.footer, { paddingBottom: insets.bottom + 8 }]}>{footerNote}{footer}</View> : null}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  root: { flex: 1, backgroundColor: colors.bg },
  body: { padding: spacing(4), gap: spacing(3) },
  footer: { paddingHorizontal: spacing(4), paddingTop: 10, backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.line },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
}));
