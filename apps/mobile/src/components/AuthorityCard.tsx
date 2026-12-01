import React from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, spacing, makeStyles, fs } from '../theme';
import type { ReferralAuthority } from '../api/types';

/* =============================================================================
 * AuthorityCard — who looks after a problem the council does not.
 *
 * Reached from two places that must say exactly the same thing: the AI's answer
 * when a resident describes a water main, and the lodge screen when they pick
 * "Water main leak" out of the list themselves. One component, because two cards
 * with the same job drift, and the half that drifts is always the after-hours
 * number.
 *
 * =============================================================================
 * THE THREE DESIGN DECISIONS, AND WHY
 * =============================================================================
 * 1. EVERY NUMBER IS TAPPABLE. A resident standing in the dark in front of a
 *    burst main should not be copying ten digits between two apps. `tel:` on a
 *    phone dials; in a desktop browser it is handled or ignored by the browser,
 *    which is why the number is also drawn as readable text rather than only as
 *    a button — a link that does nothing and shows nothing would be worse than
 *    plain text.
 *
 * 2. THE AFTER-HOURS NUMBER IS THE PROMINENT ONE WHEN IT DIFFERS. An app that
 *    prints a business-hours switchboard at 2am has failed at the only moment it
 *    was needed. Where the two numbers are the same, only one is shown: two
 *    identical numbers under different labels makes a resident wonder which one
 *    is the real one.
 *
 * 3. THE CONDITION IS SHOWN FIRST, NOT LAST. When a type has several
 *    authorities, the question the resident has to answer is "which of these is
 *    mine", and the condition the council wrote ("if the light is on a State
 *    road or a motorway") is the answer to it. Putting it under the contact
 *    details would be giving somebody a phone number and then telling them it
 *    might be the wrong one.
 *
 * =============================================================================
 * WHAT THIS CARD DOES NOT DO
 * =============================================================================
 * It does not send anything to anybody, and it does not pretend to. There is no
 * "report it to them" button that posts the resident's words to another
 * organisation, because LGERP has no integration with any of them and a button
 * that implied otherwise would leave the resident believing a report had been
 * made that nobody had received. What it offers is the authority's OWN reporting
 * page and the authority's OWN phone number, which is the honest version of the
 * same help.
 * ===========================================================================*/

function dialable(n: string): string {
  /* Everything that is not a digit or a leading plus. Australian published
     numbers are written "13 20 92", "1300 657 657", "(02) 6770 3600", and a
     tel: URI with the spaces and brackets left in is handled inconsistently. */
  return n.replace(/[^\d+]/g, '');
}

function Row({ icon, label, value, href, accessibilityLabel }: {
  icon: string; label: string; value: string; href?: string; accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const body = (
    <View style={styles.row}>
      <Ionicons name={icon as any} size={16} color={colors.brandLight} style={styles.rowIcon} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={[styles.rowValue, href ? styles.rowValueLink : null]}>{value}</Text>
      </View>
    </View>
  );
  if (!href) return body;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel || `${label}: ${value}`}
      /* 44 is the floor the accessibility gate holds this app to, and it is set
         as a real minimum height rather than with hitSlop, which
         react-native-web ignores entirely — so on the resident PWA, which is
         what councils actually serve, hitSlop is no target at all. */
      style={({ pressed }) => [styles.rowPressable, pressed && styles.pressedFade]}
      onPress={() => { Linking.openURL(href).catch(() => undefined); }}
    >
      {body}
    </Pressable>
  );
}

export function AuthorityCard({ authority, ordinal, total }: {
  authority: ReferralAuthority;
  /** 1-based, shown only when there is more than one to choose between. */
  ordinal?: number;
  total?: number;
}) {
  const styles = useStyles();
  const a = authority;
  const sameNumber = !!a.phone && !!a.afterHoursPhone && dialable(a.phone) === dialable(a.afterHoursPhone);
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Ionicons name="business-outline" size={18} color={colors.brandLight} />
        <Text style={styles.name}>
          {a.name}
          {total && total > 1 && ordinal ? ` (${ordinal} of ${total})` : ''}
        </Text>
      </View>

      {/* WHICH ONE IS MINE — above the details, see decision 3. */}
      {!!a.appliesWhen && (
        <View style={styles.whenBox}>
          <Text style={styles.whenLabel}>When this one applies</Text>
          <Text style={styles.when}>{a.appliesWhen}</Text>
        </View>
      )}

      {!!a.responsibility && <Text style={styles.responsibility}>{a.responsibility}</Text>}

      {!!a.afterHoursPhone && (
        <Row
          icon="alert-circle-outline"
          label={sameNumber ? 'Phone them' : 'Urgent, any hour'}
          value={a.afterHoursPhone}
          href={`tel:${dialable(a.afterHoursPhone)}`}
          accessibilityLabel={sameNumber
            ? `Phone ${a.name} on ${a.afterHoursPhone}`
            : `Phone ${a.name}'s urgent line on ${a.afterHoursPhone}, answered at any hour`}
        />
      )}
      {!!a.phone && !sameNumber && (
        <Row
          icon="call-outline"
          label={a.afterHoursPhone ? 'Everything else' : 'Phone them'}
          value={a.phone}
          href={`tel:${dialable(a.phone)}`}
          accessibilityLabel={`Phone ${a.name} on ${a.phone}`}
        />
      )}
      {!!a.reportUrl && (
        <Row
          icon="document-text-outline"
          label="Report it to them online"
          value="Open their reporting page"
          href={a.reportUrl}
          accessibilityLabel={`Open ${a.name}'s own reporting page`}
        />
      )}
      {!!a.website && !a.reportUrl && (
        <Row
          icon="globe-outline"
          label="Their website"
          value={a.website.replace(/^https?:\/\//, '')}
          href={a.website}
          accessibilityLabel={`Open ${a.name}'s website`}
        />
      )}
    </View>
  );
}

/**
 * The whole answer: a heading that says the council is not the one, then one
 * card per authority.
 *
 * The heading is deliberately about WHO looks after it rather than about what
 * the council does not do. "Sydney Water looks after this" is help; "the council
 * does not take water mains" is a door closing, and it is the sentence this
 * whole feature exists to stop a resident reading.
 */
export function AuthorityAnswer({ typeName, lead, authorities }: {
  typeName?: string | null;
  /** The council's own wording, when it has any. */
  lead?: string | null;
  authorities: ReferralAuthority[];
}) {
  const styles = useStyles();
  if (!authorities.length) return null;
  return (
    <View
      /* An answer the resident has to act on, so it is announced rather than
         left to be noticed (WCAG 4.1.3 Status Messages). */
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={styles.answer}
    >
      <Text style={styles.answerTitle}>
        {authorities.length === 1
          ? `${authorities[0].name} looks after this`
          : 'Another authority looks after this'}
      </Text>
      {!!typeName && <Text style={styles.answerType}>{typeName}</Text>}
      {!!lead && <Text style={styles.answerBody}>{lead}</Text>}
      {authorities.length > 1 && (
        <Text style={styles.answerBody}>
          Which one depends on where it is. What each looks after is below, so you can tell which is yours.
        </Text>
      )}
      {authorities.map((a, i) => (
        <AuthorityCard key={a.id} authority={a} ordinal={i + 1} total={authorities.length} />
      ))}
      {/* Said plainly, because the alternative is a resident who reads a phone
          number, closes the app and believes the council has it in hand. */}
      <Text style={styles.answerFoot}>
        Nothing has been sent to them. The council cannot lodge this on your behalf, so please contact them
        using the details above and they will take it from there.
      </Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  answer: {
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.brandWash,
    borderRadius: radius.md, padding: spacing(3), marginTop: spacing(3),
  },
  answerTitle: { fontWeight: '800', color: colors.text, fontSize: fs(15), marginBottom: 2 },
  answerType: { color: colors.textDim, fontSize: fs(12.5), marginBottom: spacing(2) },
  answerBody: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginBottom: spacing(2) },
  answerFoot: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: spacing(2) },

  card: {
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card,
    borderRadius: radius.md, padding: spacing(3), marginTop: spacing(2),
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing(2) },
  name: { fontWeight: '800', color: colors.text, fontSize: fs(14), flexShrink: 1 },
  whenBox: {
    marginTop: spacing(2), paddingVertical: spacing(2), paddingHorizontal: spacing(2),
    backgroundColor: colors.warnBg, borderRadius: radius.sm,
  },
  whenLabel: { color: colors.warn, fontSize: fs(11), fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  when: { color: colors.text, fontSize: fs(13), lineHeight: 19, marginTop: 2 },
  responsibility: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },

  rowPressable: { minHeight: 44, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'flex-start', marginTop: spacing(2) },
  rowIcon: { marginTop: 2, marginRight: spacing(2) },
  rowText: { flexShrink: 1 },
  rowLabel: { color: colors.textDim, fontSize: fs(11), fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 },
  rowValue: { color: colors.text, fontSize: fs(15), fontWeight: '700' },
  rowValueLink: { color: colors.brandLight, textDecorationLine: 'underline' },
  // Pressed look for the controls above (Styling R4).
  pressedFade: { opacity: 0.85 },
}));
