import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { colors, radius, spacing, tint, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, EmptyState } from '../components/ui';
import { councilContact, hasCouncilContact, telHref } from '../util/councilContact';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * CONTACT THE COUNCIL — the screen seventeen other screens were pointing at.
 *
 * Every dead end in this app ends the same way: "please contact the council and
 * they'll take the details", "contact the council and they'll link your rates
 * account", "if your bins are collected, contact the council and they will put
 * it right". Seventeen of them, and until now the app held no phone number, no
 * email address, no street address and no opening hours anywhere — so the
 * sentence was an instruction to leave the app and look the council up
 * somewhere else. See util/councilContact.ts for where the details were all
 * along and why nobody could see them.
 *
 * ---- THE RULES THIS SCREEN KEEPS ------------------------------------------
 *
 *   * NOTHING IS WRITTEN INTO IT. Every line comes from the council's own
 *     configuration. A number typed into this file would be one council's
 *     number shipped to every other council that installs the product, which is
 *     the same defect the hardcoded "Digital City Council" was (see config.ts).
 *   * A DETAIL THE COUNCIL HAS NOT GIVEN DRAWS NOTHING. Not an empty row, not a
 *     dash, and never the word "undefined". A council that has filled in
 *     nothing at all gets a screen that says so in a sentence and points at the
 *     two places the details certainly are — their website and the rates notice
 *     on the kitchen table — because a resident who needs the council now is
 *     better served by that than by a blank page.
 *   * THE PHONE NUMBER DIALS. It is the whole point of the screen on a phone,
 *     and it is why the number is a button rather than a line of text.
 * ===========================================================================*/

type Row = {
  key: string;
  label: string;
  value: string;
  icon: keyof typeof Ionicons.glyphMap;
  tone: keyof typeof tint;
  /** What tapping it does, or absent for a row that is only worth reading. */
  href?: string;
  /** What a screen reader should say the control does. */
  hint?: string;
};

export function ContactScreen(_props: AppScreenProps<'Contact'>) {
  const styles = useStyles();
  const c = councilContact();
  // The live region is on the screen before there is anything to put in it —
  // see the Banner in components/ui.tsx. A message that arrives with its own
  // container is a message a blind resident is never told about (WCAG 4.1.3).
  const [error, setError] = useState<string | null>(null);

  const rows: Row[] = [];
  if (c.phone) {
    rows.push({
      key: 'phone', label: 'Phone', value: c.phone, icon: 'call', tone: 'green',
      href: telHref(c.phone), hint: 'Calls the council.',
    });
  }
  if (c.email) {
    rows.push({
      key: 'email', label: 'Email', value: c.email, icon: 'mail', tone: 'blue',
      href: `mailto:${c.email}`, hint: 'Opens a new email to the council.',
    });
  }
  if (c.web) {
    rows.push({
      key: 'web', label: 'Website', value: c.web, icon: 'globe', tone: 'purple',
      // A council may type "www.council.nsw.gov.au", which is an address and not
      // a URL: without a scheme the browser treats it as a relative path and
      // opens the app's own host. https rather than http, because a council
      // website that does not answer on https in 2026 is a council website that
      // redirects.
      href: /^https?:\/\//i.test(c.web) ? c.web : `https://${c.web}`,
      hint: 'Opens the council’s website.',
    });
  }
  if (c.address) rows.push({ key: 'address', label: 'Address', value: c.address, icon: 'location', tone: 'orange' });
  if (c.hours) rows.push({ key: 'hours', label: 'Opening hours', value: c.hours, icon: 'time', tone: 'teal' });

  const open = async (row: Row) => {
    if (!row.href) return;
    setError(null);
    try {
      await Linking.openURL(row.href);
    } catch {
      // Say what could not be done AND leave the detail on the screen, which is
      // the thing the resident actually needs: a phone that cannot dial from
      // the app is still a number they can key in.
      setError(`This device could not open ${row.label.toLowerCase()} for you. The ${row.label.toLowerCase()} is ${row.value}.`);
    }
  };

  return (
    <Screen title="Contact the council">
      <Banner kind="error">{error}</Banner>

      <View style={styles.hero}>
        <View style={styles.heroIcon}><Ionicons name="business" size={26} color={colors.brand} /></View>
        {/* Their name, or "your council" — never another council's name. */}
        <Text style={styles.heroName}>{c.councilName || 'Your council'}</Text>
        {hasCouncilContact(c) && (
          <Text style={styles.heroSub}>Here is how to reach us.</Text>
        )}
      </View>

      {hasCouncilContact(c) ? (
        rows.map((r) => {
          const body = (
            <>
              <View style={[styles.rowIcon, { backgroundColor: tint[r.tone].bg }]}>
                <Ionicons name={r.icon} size={20} color={tint[r.tone].fg} />
              </View>
              <View style={styles.fill}>
                <Text style={styles.rowLabel}>{r.label.toUpperCase()}</Text>
                <Text style={styles.rowValue}>{r.value}</Text>
              </View>
              {!!r.href && <Ionicons name="chevron-forward" size={18} color={colors.textDim} />}
            </>
          );
          /* A row that does nothing is not a button. An address and a pair of
             opening hours are there to be read, and announcing them as controls
             would put two things in the buttons rotor that cannot be pressed
             (WCAG 4.1.2). `accessible` groups the label with its value so a
             screen reader reads "Address: 300 Barangaroo Avenue" as one thing
             rather than as two loose runs of text. */
          if (!r.href) {
            return (
              <View key={r.key} style={styles.row} accessible accessibilityLabel={`${r.label}: ${r.value}`}>
                {body}
              </View>
            );
          }
          return (
            /* Sized with a real minHeight rather than padding and a hitSlop:
               react-native-web's Pressable ignores hitSlop entirely, so a
               control that relies on it is the size of its glyph on the build
               residents run (WCAG 2.5.8). */
            <Pressable
              key={r.key}
              accessibilityRole="button"
              accessibilityLabel={`${r.label}: ${r.value}`}
              accessibilityHint={r.hint}
              onPress={() => open(r)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              {body}
            </Pressable>
          );
        })
      ) : (
        /* A council that has configured nothing. Honest, and still useful: it
           names the two places the details certainly are. */
        <EmptyState
          icon={<Ionicons name="call-outline" size={44} color={colors.brandLight} />}
          title="No contact details yet"
          body={`${c.councilName || 'Your council'} has not added their phone number or address to the app yet. `
            + 'You will find them on the council’s website and on your rates notice. '
            + 'Anything you have lodged in the app is still with the council and can be followed from Service Requests.'}
        />
      )}

      {hasCouncilContact(c) && (
        <Text style={styles.foot}>
          Requests you have lodged in the app can be followed, and added to, under Service Requests — you do not
          need to ring about them.
        </Text>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  hero: { alignItems: 'center', marginBottom: spacing(4) },
  heroIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.brandDim, alignItems: 'center', justifyContent: 'center', marginBottom: spacing(2) },
  heroName: { ...(type.h2 as any), color: colors.brand, textAlign: 'center' },
  heroSub: { color: colors.textDim, fontSize: fs(13), marginTop: 2 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64,
    backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3),
  },
  rowIcon: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { color: colors.textDim, fontSize: fs(10.5), fontWeight: '700', letterSpacing: 0.6 },
  rowValue: { color: colors.text, fontSize: fs(15.5), fontWeight: '600', marginTop: 3, lineHeight: 22 },
  foot: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 19, marginTop: spacing(2) },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  pressed: { opacity: 0.9 },
}));
