import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, type, makeStyles } from '../theme';
import { runBootstrap, type BootstrapResult } from './runBootstrap';

/* =============================================================================
 * A NAMED FAILURE, NEVER A SPINNER.
 *
 * This is the third of the three defences in NATIVE-RELEASE.md's "The address in
 * the binary", and the one that decides what a bad day looks like for a
 * resident. A store binary carries a hostname that was agreed with the council's
 * IT when the app was cut. If that name stops answering — the council moved and
 * did not tell us, a certificate lapsed, the server is down, the resident is on
 * a captive-portal wifi — the app has nothing to talk to.
 *
 * What it must NOT do then is spin. A spinner is indistinguishable from a slow
 * network, tells the resident nothing they can act on, and gives a council's
 * help desk nothing to work from: "the app doesn't work" is not a fault report.
 *
 * So the screen names the three things that turn it into one:
 *
 *   * WHICH COUNCIL this app is — because a resident holding "Armidale Regional
 *     Council" needs to know they are looking at the right app;
 *   * WHICH ADDRESS it tried — the thing an IT officer needs and the only thing
 *     that distinguishes "our server is down" from "your app is out of date";
 *   * WHO TO RING — baked in from the manifest, because the app cannot fetch a
 *     support number from a server it cannot reach. The manifest validator
 *     refuses a store build that has no support contact at all, which is what
 *     makes this line always present.
 *
 * And a "Try again", because by far the most common cause is a resident in a
 * lift, and the second most common is a phone that has just joined a wifi
 * network it has not signed in to yet.
 *
 * ---- WHY THIS WRAPS THE APP RATHER THAN BEING A SCREEN ----------------------
 * The address has to be settled before ANYTHING makes a request — including the
 * sign-in screen, which is the first thing a new resident sees and the first
 * thing that fails. Wrapping means there is exactly one moment at which the
 * question is asked.
 *
 * ---- AND WHY THE WEB BUILD GETS NONE OF IT ---------------------------------
 * `Bootstrap.web.tsx` is a pass-through. The PWA resolves its API address from
 * the page it was served by, so it has no baked address that can be stale and
 * nothing to look up. See bootstrap.web.ts.
 * ========================================================================== */

export function Bootstrap({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  const [state, setState] = useState<BootstrapResult | null>(null);
  const [checking, setChecking] = useState(true);
  const mounted = useRef(true);

  const attempt = useCallback(async () => {
    setChecking(true);
    let result: BootstrapResult | null = null;
    try {
      result = await runBootstrap();
    } catch {
      /*
       * The bootstrap is an EXTRA and is never allowed to be the reason the app
       * does not start. Anything unexpected in it — a storage backend that
       * throws, a fetch implementation that behaves oddly on some platform — and
       * the app opens on the baked address, which is what it would have used
       * anyway before any of this existed.
       */
      result = null;
    }
    if (!mounted.current) return;
    setState(result);
    setChecking(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    attempt();
    return () => { mounted.current = false; };
  }, [attempt]);

  // The brief moment before the answer. Not a bare spinner: it says who it is
  // reaching, so that even the half second reads as the app doing something on
  // the resident's behalf.
  if (checking) {
    return (
      <View style={styles.centre} accessibilityLabel="Connecting">
        <ActivityIndicator color={colors.brand} size="large" />
        <Text style={styles.connecting}>
          {state?.councilName ? `Connecting to ${state.councilName}…` : 'Connecting to your council…'}
        </Text>
      </View>
    );
  }

  // Either it worked, or the bootstrap itself fell over and the baked address is
  // in play — in both cases the app runs. Only an explicit "nothing answered"
  // stops here.
  if (!state || state.phase === 'ready') return <>{children}</>;

  return <UnreachableScreen state={state} onRetry={attempt} />;
}

function UnreachableScreen({ state, onRetry }: { state: BootstrapResult; onRetry: () => void }) {
  const styles = useStyles();
  const council = state.councilName || 'your council';
  const contacts: Array<{ label: string; value: string; href: string }> = [];
  if (state.support.phone) contacts.push({ label: 'Call', value: state.support.phone, href: `tel:${String(state.support.phone).replace(/\s+/g, '')}` });
  if (state.support.email) contacts.push({ label: 'Email', value: state.support.email, href: `mailto:${state.support.email}` });
  if (state.support.url) contacts.push({ label: 'Website', value: state.support.url, href: state.support.url });

  return (
    <ScrollView contentContainerStyle={styles.failWrap}>
      <View style={styles.card}>
        {/* aria-level is stated rather than left to React Native Web, which makes
            every accessibilityRole="header" a level 1 by default. This screen is a
            full-page takeover with no AppHeader above it, so its title IS the
            page's level 1 — but the app writes that down everywhere else
            (SignInScreen, RegisterScreen), and a default that has already been
            wrong once is not a thing to rely on. */}
        <Text style={styles.title} accessibilityRole="header" aria-level={1}>Can’t reach {council}</Text>
        <Text style={styles.body}>
          The app could not connect to {council}’s system. Your phone may be offline, or the council’s
          system may be temporarily unavailable.
        </Text>

        {/* The address, verbatim. It is the one line a help desk can act on, and
            it is why this screen exists rather than a spinner. */}
        <Text style={styles.label}>Address tried</Text>
        {state.tried.map((t) => (
          <Text key={t} style={styles.mono} selectable>{t}</Text>
        ))}

        {contacts.length > 0 && (
          <>
            <Text style={styles.label}>If it keeps happening</Text>
            {contacts.map((c) => (
              <Pressable
                key={c.href}
                accessibilityRole="link"
                accessibilityLabel={`${c.label} ${council} on ${c.value}`}
                onPress={() => { Linking.openURL(c.href).catch(() => undefined); }}
                style={({ pressed }) => [styles.contact, pressed && styles.contactPressed]}
              >
                <Text style={styles.contactLabel}>{c.label}</Text>
                <Text style={styles.contactValue}>{c.value}</Text>
              </Pressable>
            ))}
          </>
        )}

        <Pressable
          accessibilityRole="button"
          onPress={onRetry}
          style={({ pressed }) => [styles.retry, pressed && styles.retryPressed]}
        >
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles(() => ({
  centre: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg, padding: spacing(6) },
  connecting: { ...type.body, color: colors.textDim, marginTop: spacing(4), textAlign: 'center' },
  failWrap: { flexGrow: 1, justifyContent: 'center', backgroundColor: colors.bg, padding: spacing(5) },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: spacing(5) },
  title: { ...type.h2, color: colors.text, marginBottom: spacing(3) },
  body: { ...type.body, color: colors.text, marginBottom: spacing(4) },
  label: { ...type.label, color: colors.textDim, marginTop: spacing(2), marginBottom: spacing(1) },
  mono: { ...type.small, color: colors.text, marginBottom: spacing(1) },
  contact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: spacing(3), paddingHorizontal: spacing(3), borderRadius: radius.md, backgroundColor: colors.brandDim, marginBottom: spacing(2) },
  contactPressed: { backgroundColor: colors.brandWash },
  contactLabel: { ...type.label, color: colors.brandLight },
  contactValue: { ...type.body, color: colors.text },
  retry: { marginTop: spacing(4), backgroundColor: colors.brand, borderRadius: radius.md, paddingVertical: spacing(3), alignItems: 'center' },
  retryPressed: { backgroundColor: colors.brandActive },
  retryText: { ...type.body, color: colors.white, fontWeight: '600' },
}));
