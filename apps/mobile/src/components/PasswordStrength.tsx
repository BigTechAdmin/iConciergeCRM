import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, spacing, makeStyles, fs } from '../theme';
import { portal } from '../api/portal';
import type { PasswordPolicy, PasswordVerdict } from '../api/types';

/* -----------------------------------------------------------------------------
 * The resident-side password strength indicator, used on Create Account and on
 * Change Password.
 *
 * IT IS THE SERVER'S OPINION, NOT THIS FILE'S. Every rule — the minimum length,
 * the blocked-password list, "not your own name", "not the council's name", the
 * keyboard-run and repeat checks — is applied on the server, and this asks it
 * rather than reimplementing any of it. Two implementations would drift, and the
 * first time they drifted this bar would say "Strong" about a password the
 * server was about to refuse. The rules used to live here as `length < 6`
 * alongside a `length < 5` in the staff app and something else again on the
 * server; that is exactly the drift this avoids.
 *
 * IT HELPS RATHER THAN NAGS. Before anything is typed it states the minimum, so
 * nobody meets the rules by being refused. While typing it offers ONE
 * suggestion, phrased as a suggestion. Once the password is good it says the
 * word and stops — a meter that keeps talking after "Strong" is what teaches
 * people to stop at the shortest thing that gets past it.
 *
 * IT NEVER BLOCKS THE FORM ON ITS OWN. If the request fails — the resident is on
 * a train, the council's server is still starting — the screen still works and
 * the server still decides at Submit. A strength meter is guidance; it is not a
 * gate, and building it as one would mean an offline resident cannot register.
 * -------------------------------------------------------------------------- */

/** Two poor steps and two good ones. A five-colour gradient invites people to
 *  aim for the first green, which is not where we want them to stop. */
const BAR = () => [colors.strengthTrack, colors.danger, colors.strengthFair, colors.strengthGood, colors.strengthStrong];

export function PasswordStrength({
  password,
  identifiers = [],
  onVerdict,
}: {
  password: string;
  /** The resident's own email and name, so "anyone who knows you would guess
   *  that" is checked while they type rather than only at Submit. */
  identifiers?: (string | null | undefined)[];
  onVerdict?: (v: PasswordVerdict | null) => void;
}) {
  const styles = useStyles();
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  const [verdict, setVerdict] = useState<PasswordVerdict | null>(null);
  // Typing is faster than a round trip, so a reply that arrives after a newer
  // one must be dropped — otherwise the bar jumps backwards as old answers land.
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    portal.passwordCheck()
      .then((r) => { if (live && r?.policy) setPolicy(r.policy); })
      .catch(() => undefined);   // guidance, never a gate — see the note above
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!password) { setVerdict(null); onVerdict?.(null); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      portal.passwordCheck(password, identifiers.filter((x): x is string => !!x))
        .then((r) => {
          if (mine !== seq.current) return;
          if (r?.policy) setPolicy(r.policy);
          setVerdict(r?.strength ?? null);
          onVerdict?.(r?.strength ?? null);
        })
        .catch(() => undefined);
    }, 350);
    return () => clearTimeout(t);
    // `identifiers` is rebuilt on every render, so it is deliberately not a
    // dependency: including it would restart this timer on every keystroke in
    // the name and email fields as well.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password]);

  const score = verdict?.score ?? 0;
  const message = password
    ? `${verdict?.label ?? '…'}${verdict?.hint ? ` — ${verdict.hint}` : ''}`
    : policy
      ? `At least ${policy.minLength} characters. A few unrelated words beat a short jumble.`
      : '';

  return (
    <View style={styles.wrap}>
      <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {[1, 2, 3, 4].map((i) => (
          <View key={i} style={[styles.bar, { backgroundColor: i <= score ? BAR()[score] : colors.line }]} />
        ))}
      </View>
      {/* 'polite', not 'assertive': this changes on every keystroke, and an
          assertive region would interrupt a screen reader mid-word each time. */}
      <Text style={styles.text} accessibilityLiveRegion="polite">{message}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  wrap: { marginTop: -spacing(2), marginBottom: spacing(3) },
  bars: { flexDirection: 'row', gap: 4, marginBottom: 4 },
  bar: { flex: 1, height: 4, borderRadius: 2 },
  text: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, minHeight: 17 },
}));
